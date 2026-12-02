import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type CatalogEntry,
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
    expect(entry.template.stage).toBe("available");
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
      `\tfind /etc/apache2 -name '*.conf' -type f -exec sed -ri -e "s!/var/www/html!$PWD!g" -e "s!Directory /var/www/!Directory $PWD!g" '{}' +`,
      "COPY wp-config.php ./",
      "COPY opscrew-smtp.php /usr/src/opscrew-smtp.php",
    ]);
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "opscrew-smtp.php",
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
    expect(generation.plan.app).toMatchObject({
      port: 80,
      healthPath: "/wp-admin/install.php?step=1",
      memoryMb: 512,
      build: { builder: "own-dockerfile", probe: "none", workdir: "/usr/src/wordpress" },
    });
    expect(generation.plan.storage).toEqual({ files: { dir: "wp-content" } });
    expect(generation.plan.services).toEqual([
      {
        kind: "mariadb",
        version: "12.3",
        memoryMb: 384,
        reason: "WordPress needs mariadb.",
        licence: "GPL-2.0",
      },
    ]);
  });

  it("takes the authentication keys and salts as generated secrets and SMTP from the relay", () => {
    expect(generation.plan.app.env).toEqual([
      ...KEYS.map((name) => ({ name, secret: true, source: "generated" })),
      { name: "SMTP_HOST", secret: false, source: "user" },
      { name: "SMTP_PORT", secret: false, source: "user" },
      { name: "SMTP_SECURE", secret: false, source: "user" },
      { name: "SMTP_FROM", secret: false, source: "user" },
      { name: "SMTP_USERNAME", secret: true, source: "user", optional: true },
      { name: "SMTP_PASSWORD", secret: true, source: "user", optional: true },
    ]);
    expect(generation.variables).toEqual({
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "587",
      SMTP_SECURE: "tls",
      SMTP_FROM: "wordpress@example.com",
    });
    expect(generation.inputsRecorded.smtp).not.toHaveProperty("login");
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
    expect(without.plan.app.env.map((variable) => variable.name)).toEqual(KEYS);
    expect(without.variables).toEqual({});
  });

  it("reads the core's database names and the SMTP and key variables, and nothing else", () => {
    const config = generation.files["wp-config.php"] ?? "";
    const smtp = generation.files["opscrew-smtp.php"] ?? "";
    expect(reads(config)).toEqual(["DATABASE_URL"]);
    const parts = { host: "DB_HOST", port: "DB_PORT", path: "DB_NAME", user: "DB_USER" };
    for (const [part, name] of Object.entries({ ...parts, pass: "DB_PASSWORD" })) {
      expect(config).toContain(`$opscrew_db( '${part}', '${name}' )`);
    }
    for (const name of KEYS) expect(config).toMatch(new RegExp(`=> '${name}',\\n`));
    expect(config).not.toMatch(/'WORDPRESS_DB_/);
    expect(config).toContain("require_once '/usr/src/opscrew-smtp.php';");
    expect(reads(smtp).sort()).toEqual(Object.values(entry.template.smtp?.env ?? {}).sort());
    expect(smtp).toContain("'phpmailer_init'");
    for (const php of [config, smtp]) {
      expect(php).not.toMatch(/\beval\s*\(|\$_(?:GET|POST|REQUEST|COOKIE)|\becho\b|\bprint\b/);
    }
  });

  it("passes the core check", () => {
    expect(coreCheck(generation.plan)).toEqual({ ok: true });
  });

  it("reports exactly blocker G1 (no declared app)", () => {
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G1"]);
    expect(generation.requirements).toEqual({ resources: entry.template.resources });
  });
});
