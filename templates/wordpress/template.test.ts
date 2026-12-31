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

/** The site's address and first administrator, from the sample inputs. */
const SITE = {
  WORDPRESS_SITE_URL: "https://blog.example.com",
  WORDPRESS_ADMIN_USERNAME: "admin",
  WORDPRESS_ADMIN_EMAIL: "admin@example.com",
};

let entry: CatalogEntry;
let generation: Generation;

/** Generates the template with the sample inputs, changed by `change`. */
function run(change: (inputs: Record<string, unknown>) => void = () => {}): Generation {
  const inputs = structuredClone(entry.sampleInputs) as Record<string, unknown>;
  change(inputs);
  const generated = generate(entry.template, entry.files, inputs, {
    ...CATALOG,
    coreVersion: "0.2.18",
  });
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
      `\tfind /etc/apache2 -name '*.conf' -type f -exec sed -ri -e "s!/var/www/html!$PWD!g" -e "s!Directory /var/www/!Directory $PWD!g" '{}' +; \\`,
      "\trm -f wp-config-docker.php wp-admin/install.php; \\",
      "\tchown -R root:root .; \\",
      "\tchown -R www-data:www-data wp-content",
      "COPY wp-config.php opscrew-health.php opscrew-install.php ./",
      "COPY opscrew-smtp.php /usr/src/opscrew-smtp.php",
      "COPY uploads.ini /usr/local/etc/php/conf.d/opscrew-uploads.ini",
      "COPY apache-workers.conf /etc/apache2/conf-available/opscrew-workers.conf",
      "RUN a2enconf opscrew-workers",
      // Without capabilities, a root Apache couldn't write www-data's wp-content.
      "USER www-data",
    ]);
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "apache-workers.conf",
      "opscrew-health.php",
      "opscrew-install.php",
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

  it("serves port 80, installs WordPress in its release command and keeps wp-content", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 80,
      healthPath: "/opscrew-health.php",
      maxBodyMb: 64,
      memoryMb: 512,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    // The core reads the app's folder, which `storage` is relative to, from this WORKDIR.
    expect(generation.files.Dockerfile?.split("\n")).toContain("WORKDIR /usr/src/wordpress");
    expect(declaredApp(generation.declared).storage).toEqual({
      files: { dir: "wp-content", snapshot: "live" },
    });
    const health = generation.files["opscrew-health.php"] ?? "";
    expect(health).toContain("define( 'SHORTINIT', true );");
    expect(health).toContain("require __DIR__ . '/wp-load.php';");
    // 200 only for an installed site that can write its files.
    expect(health).toContain('"SELECT ID FROM {$wpdb->users} LIMIT 1"');
    expect(health).toContain("is_writable( $opscrew_folder )");
    expect(health).toContain("http_response_code( 503 );");
    expect(health).not.toMatch(/\$_(?:GET|POST|REQUEST|COOKIE|SERVER)|\beval\s*\(/);
    expect(declaredApp(generation.declared).app.releaseCommand).toBe(
      "/usr/local/bin/php /usr/src/wordpress/opscrew-install.php",
    );
    expect(declaredApp(generation.declared).services).toEqual([
      {
        kind: "mariadb",
        memoryMb: 384,
      },
    ]);
  });

  it("takes the authentication keys and salts as generated secrets and SMTP from the relay", () => {
    expect(declaredApp(generation.declared).app.env).toEqual([
      { name: "WORDPRESS_SITE_URL", secret: false },
      { name: "WORDPRESS_ADMIN_USERNAME", secret: false },
      { name: "WORDPRESS_ADMIN_EMAIL", secret: false },
      ...KEYS.map((name) => ({ name, secret: true })),
      { name: "WORDPRESS_ADMIN_PASSWORD", secret: true },
      { name: "SMTP_HOST", secret: false },
      { name: "SMTP_PORT", secret: false },
      { name: "SMTP_SECURE", secret: false },
      { name: "SMTP_FROM", secret: false },
      { name: "SMTP_USERNAME", secret: true, optional: true },
      { name: "SMTP_PASSWORD", secret: true, optional: true },
    ]);
    expect(generation.variables).toEqual({
      ...SITE,
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "587",
      SMTP_SECURE: "tls",
      SMTP_FROM: "wordpress@example.com",
    });
    expect(generation.inputsRecorded.smtp).not.toHaveProperty("login");
    expect(generation.generatedSecrets).toEqual([...KEYS, "WORDPRESS_ADMIN_PASSWORD"].sort());
  });

  it("starts an install over that stopped halfway, and removes nothing else", () => {
    const install = generation.files["opscrew-install.php"] ?? "";
    const at = (text: string) => install.indexOf(text);
    // The mark is set before wp_install() and removed after the last check.
    expect(at("'CREATE TABLE %i (id INT)'")).toBeLessThan(at("\nwp_install( "));
    expect(at("'DROP TABLE %i', $opscrew_mark")).toBeGreaterThan(at("could not finish"));
    expect(install.match(/DROP TABLE/g)).toHaveLength(2);
    expect(at("'DROP TABLE %i', $opscrew_table")).toBeGreaterThan(at("if ( $opscrew_stopped ) {"));
    expect(generation.files["opscrew-health.php"]).toContain("{$wpdb->prefix}opscrew_install");
    // Without it WordPress refuses to load on half of its tables.
    expect(at("define( 'WP_REPAIRING', true );")).toBeLessThan(at("/wp-load.php"));
  });

  it("changes nothing in a database that holds only part of a site", () => {
    const install = generation.files["opscrew-install.php"] ?? "";
    const at = (text: string) => install.indexOf(text);
    // Users without settings, before the upgrade; content without users, before the mark.
    expect(at("if ( ! $opscrew_version ) {")).toBeLessThan(at("\twp_upgrade();"));
    expect(at("'SELECT 1 FROM %i LIMIT 1'")).toBeGreaterThan(at("\twp_upgrade();"));
    expect(at("'SELECT 1 FROM %i LIMIT 1'")).toBeLessThan(at("'CREATE TABLE %i (id INT)'"));
    expect(install.match(/opscrew_fail\( \$opscrew_part \);/g)).toHaveLength(2);
  });

  it("keeps a site imported over a stopped install", () => {
    const install = generation.files["opscrew-install.php"] ?? "";
    expect(install.indexOf("'SELECT ID FROM %i WHERE ID > 3 LIMIT 1'")).toBeGreaterThan(-1);
    expect(install.indexOf("'SELECT ID FROM %i WHERE ID > 3 LIMIT 1'")).toBeLessThan(
      install.indexOf("'DROP TABLE %i', $opscrew_table"),
    );
  });

  it("fails a release that WordPress ends early, whatever its exit code", () => {
    const install = generation.files["opscrew-install.php"] ?? "";
    // Every success goes through opscrew_done(), and the check is there before WordPress loads.
    expect(install.match(/exit\( 0 \)/g)).toHaveLength(1);
    expect(install).toContain("if ( ! defined( 'OPSCREW_ENDED' ) ) {");
    expect(install.indexOf("register_shutdown_function(")).toBeLessThan(
      install.indexOf("/wp-load.php"),
    );
    // Before WordPress loads, too: its own error page would wait for the lost database for ever.
    expect(install.indexOf("['wp_filter']['wp_die_handler']")).toBeLessThan(
      install.indexOf("/wp-load.php"),
    );
    expect(install).toMatch(/if \( false === .*'DROP TABLE %i', \$opscrew_mark/);
  });

  it("offers no update of WordPress itself, only of plugins and themes", () => {
    expect(generation.files["wp-config.php"]).toContain(
      "return 'update_core' === $cap ? array( 'do_not_allow' ) : $caps;",
    );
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
    expect(declaredApp(without.declared).app.env.map((variable) => variable.name)).toEqual([
      ...Object.keys(SITE),
      ...KEYS,
      "WORDPRESS_ADMIN_PASSWORD",
    ]);
    expect(without.variables).toEqual(SITE);
  });

  it("creates the first administrator while the site has no user, never printing the password", () => {
    const install = generation.files["opscrew-install.php"] ?? "";
    expect([...new Set(reads(install))].sort()).toEqual(
      [...Object.keys(SITE), "WORDPRESS_ADMIN_PASSWORD"].sort(),
    );
    // Only from the command line: the file is in the served folder.
    expect(install).toMatch(/\*\/\n\nif \( 'cli' !== PHP_SAPI \) \{\n\texit;\n\}\n/);
    // A site that is set up keeps its administrator: the first wp_install() comes after that check.
    expect(install).toContain("if ( $opscrew_users && ! $opscrew_stopped ) {");
    expect(install.indexOf("\nwp_install( ")).toBeGreaterThan(install.indexOf("\twp_upgrade();"));
    for (const [line] of install.matchAll(/^.*(?:\becho\b|fwrite|opscrew_fail\().*$/gm))
      expect(line).not.toMatch(/\$opscrew_password|getenv/);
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
    // The code is root's, so WordPress's own test would ask for an FTP login.
    expect(config).toContain("define( 'FS_METHOD', 'direct' );");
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
    expect(coreCheck(generation.declared, "0.2.18")).toEqual({ ok: true });
  });

  it("reports no blockers", () => {
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(generation.requirements).toEqual({ resources: entry.template.resources });
  });
});
