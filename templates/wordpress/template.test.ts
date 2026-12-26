import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type CatalogEntry,
  declaredApp,
  type Generation,
  generate,
  validateCatalog,
} from "../../schema/src/index";
import { coreCheck } from "../../scripts/core-check";
import { readTree } from "../../scripts/read-tree";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };
const IMAGE =
  "docker.io/library/wordpress@sha256:5514072bf6fadd563e98959724880fbc0afb99455a8644e878d373aabf7706d5";

const KEYS = [
  "WORDPRESS_AUTH_KEY",
  "WORDPRESS_SECURE_AUTH_KEY",
  "WORDPRESS_LOGGED_IN_KEY",
  "WORDPRESS_NONCE_KEY",
  "WORDPRESS_AUTH_SALT",
  "WORDPRESS_SECURE_AUTH_SALT",
  "WORDPRESS_LOGGED_IN_SALT",
  "WORDPRESS_NONCE_SALT",
];

let entry: CatalogEntry;
let generation: Generation;

/** Generates the template with the sample inputs, changed by `change`. */
function run(change: (inputs: Record<string, unknown>) => void = () => {}): Generation {
  const inputs = structuredClone(entry.sampleInputs) as Record<string, unknown>;
  change(inputs);
  const generated = generate(entry.template, entry.files, inputs, CATALOG);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  return generated.generation;
}

/** The variables a PHP file reads with `getenv( '<NAME>' )`. */
function reads(php: string): string[] {
  return [...php.matchAll(/getenv\(\s*'([A-Z_]+)'\s*\)/g)].map((match) => match[1] ?? "");
}

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/wordpress"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the WordPress template");
  entry = found;
  generation = run();
});

describe("the WordPress template", () => {
  it("validates as the catalog's only template here", () => {
    expect(entry.template.id).toBe("wordpress");
    // Offered again once its first deploy works (opscrew-hub/templates#67).
    expect(entry.template.stage).toBe("example");
    expect(entry.template.category).toBe("cms");
    expect(entry.template.smtp?.need).toBe("optional");
  });

  it("generates a Dockerfile that serves the pinned image's own copy of WordPress", () => {
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      `FROM ${IMAGE}`,
      "WORKDIR /usr/src/wordpress",
      "RUN set -eux; \\",
      `\tfind /etc/apache2 -name '*.conf' -type f -exec sed -ri -e "s!/var/www/html!$PWD!g" -e "s!Directory /var/www/!Directory $PWD!g" '{}' +; \\`,
      "\trm -f wp-config-docker.php",
      "COPY wp-config.php opscrew-health.php ./",
      "COPY opscrew-smtp.php /usr/src/opscrew-smtp.php",
      "COPY uploads.ini /usr/local/etc/php/conf.d/opscrew-uploads.ini",
      "COPY apache-workers.conf /etc/apache2/conf-available/opscrew-workers.conf",
      "RUN a2enconf opscrew-workers",
    ]);
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "apache-workers.conf",
      "opscrew-health.php",
      "opscrew-smtp.php",
      "opscrew/declared.yaml",
      "uploads.ini",
      "wp-config.php",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "docker.io/library/wordpress",
        tag: "7.1.5-php8.3-apache",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 80 with a health route that answers before the install wizard, keeping wp-content", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 80,
      healthPath: "/opscrew-health.php",
      maxBodyMb: 64,
      memoryMb: 512,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    // The core reads the app's folder, which `storage` is relative to, from this WORKDIR.
    expect(generation.files.Dockerfile?.split("\n")).toContain("WORKDIR /usr/src/wordpress");
    expect(declaredApp(generation.declared).storage).toEqual({ files: { dir: "wp-content" } });
    const health = generation.files["opscrew-health.php"] ?? "";
    expect(health).toContain("define( 'SHORTINIT', true );");
    expect(health).toContain("require __DIR__ . '/wp-load.php';");
    expect(health).not.toMatch(/\$_(?:GET|POST|REQUEST|COOKIE|SERVER)|\beval\s*\(/);
    expect(declaredApp(generation.declared).services).toEqual([
      {
        kind: "mariadb",
        memoryMb: 384,
      },
    ]);
  });

  it("takes the authentication keys and salts as generated secrets and SMTP from the relay", () => {
    expect(declaredApp(generation.declared).app.env).toEqual([
      ...KEYS.map((name) => ({ name, secret: true })),
      { name: "SMTP_HOST", secret: false },
      { name: "SMTP_PORT", secret: false },
      { name: "SMTP_SECURE", secret: false },
      { name: "SMTP_FROM", secret: false },
      { name: "SMTP_USERNAME", secret: true, optional: true },
      { name: "SMTP_PASSWORD", secret: true, optional: true },
    ]);
    expect(generation.variables).toEqual({
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "587",
      SMTP_SECURE: "tls",
      SMTP_FROM: "wordpress@example.com",
    });
    expect(generation.inputsRecorded.smtp).not.toHaveProperty("login");
    expect(generation.generatedSecrets).toEqual([...KEYS].sort());
  });

  it("maps STARTTLS, implicit TLS and none through tlsValues to what PHPMailer reads", () => {
    const secure = (tls: string, port: number) =>
      run((inputs) => {
        const smtp = inputs.smtp as Record<string, unknown>;
        smtp.tls = tls;
        smtp.port = port;
        if (tls === "none") delete smtp.login;
      }).variables.SMTP_SECURE;
    expect(secure("starttls", 587)).toBe("tls");
    expect(secure("implicit", 465)).toBe("ssl");
    expect(secure("none", 25)).toBe("none");
  });

  it("generates without SMTP, which it only optionally takes", () => {
    const without = run((inputs) => {
      delete inputs.smtp;
    });
    expect(declaredApp(without.declared).app.env.map((variable) => variable.name)).toEqual(KEYS);
    expect(without.variables).toEqual({});
  });

  it("reads the core's database names and the SMTP and key variables, and nothing else", () => {
    const config = generation.files["wp-config.php"] ?? "";
    const smtp = generation.files["opscrew-smtp.php"] ?? "";
    expect([...new Set(reads(config))].sort()).toEqual(
      ["DATABASE_URL", "DB_HOST", "DB_NAME", "DB_PASSWORD", "DB_PORT", "DB_USER"].sort(),
    );
    // DB_* only when DB_HOST is set, else only DATABASE_URL: the two never mix.
    expect(config).toMatch(
      /if \( '' !== \(string\) getenv\( 'DB_HOST' \) \) \{[^}]*\} else \{[^}]*'DATABASE_URL'/,
    );
    expect(config).toContain("define( 'WP_AUTO_UPDATE_CORE', false );");
    expect(config).toMatch(/\nunset\( \$opscrew_db, /);
    for (const name of KEYS) expect(config).toMatch(new RegExp(`=> '${name}',\\n`));
    expect(config).not.toMatch(/'WORDPRESS_DB_/);
    expect(config).toContain("require_once '/usr/src/opscrew-smtp.php';");
    expect(reads(smtp).sort()).toEqual(Object.values(entry.template.smtp?.env ?? {}).sort());
    expect(smtp).toContain("'phpmailer_init'");
    // TLS is off only for exactly `none`; an unknown value keeps PHPMailer's automatic STARTTLS.
    expect(smtp.match(/SMTPAutoTLS = false/g)).toHaveLength(1);
    expect(smtp).toMatch(
      /if \( 'none' === \$secure \) \{\s*\$phpmailer->SMTPSecure\s*= '';\s*\$phpmailer->SMTPAutoTLS = false;/,
    );
    for (const php of [config, smtp]) {
      expect(php).not.toMatch(/\beval\s*\(|\$_(?:GET|POST|REQUEST|COOKIE)|\becho\b|\bprint\b/);
    }
  });

  it("lets 64 MB uploads through PHP and caps Apache's workers for its memory", () => {
    const uploads = generation.files["uploads.ini"] ?? "";
    expect(uploads).toMatch(/^upload_max_filesize = 64M$/m);
    expect(uploads).toMatch(/^post_max_size = 64M$/m);
    expect(generation.files["apache-workers.conf"]).toMatch(
      /<IfModule mpm_prefork_module>\s*MaxRequestWorkers 12\s*<\/IfModule>/,
    );
  });

  it("passes the core check", () => {
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("reports no blockers", () => {
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(generation.requirements).toEqual({ resources: entry.template.resources });
  });
});
