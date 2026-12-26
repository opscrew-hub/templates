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
const PHP =
  "docker.io/library/php@sha256:95c1a1dfaaffef4bcfee563838c50620457a3c00196c4bf5ddb66934d707fea2";
const COMPOSER =
  "docker.io/library/composer@sha256:5b2137f112f939a92788ceb5e55f54859d9dbf467a44037cf7760bdda949f365";
const ARCHIVE =
  "https://raw.githubusercontent.com/flarum/installation-packages/8c23093dea910c2c13b20fae408f458ee50efe5c/packages/v2.x/v2.0.2/flarum-v2.0.2-php8.4.tar.gz";
const ARCHIVE_SHA256 = "5de9af0920f09706eff008cce41a96568c78a9bb4b12c7f75b66d86debdb5fef";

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

/** A Dockerfile's instructions: no comments or blank lines. */
function instructionLines(dockerfile: string): string[] {
  return dockerfile.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
}

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/flarum"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Flarum template");
  entry = found;
  generation = run();
});

describe("the Flarum template", () => {
  it("validates as the catalog's only template here, without SMTP", () => {
    expect(entry.template.id).toBe("flarum");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("forum");
    // Flarum reads its mail settings only from its database (the report's blocker): no SMTP yet.
    expect(entry.template.smtp).toBeUndefined();
  });

  it("builds Flarum's release archive, checked by its SHA-256, without the extension manager", () => {
    const lines = instructionLines(generation.files.Dockerfile ?? "");
    expect(lines.slice(0, 14)).toEqual([
      `FROM ${PHP} AS flarum`,
      `COPY --from=${COMPOSER} /usr/bin/composer /usr/local/bin/composer`,
      "WORKDIR /flarum",
      "RUN set -eux; \\",
      `\tcurl -fsSL --proto '=https' -o /tmp/flarum.tar.gz ${ARCHIVE}; \\`,
      `\techo '${ARCHIVE_SHA256}  /tmp/flarum.tar.gz' | sha256sum -c -; \\`,
      // The archive's entries belong to uid 33 (www-data); extracted as root's, the code is root's.
      "\ttar --no-same-owner -xzf /tmp/flarum.tar.gz; \\",
      "\trm /tmp/flarum.tar.gz; \\",
      // Offline, from the archive's own lock: Packagist is never asked.
      "\tCOMPOSER_ALLOW_SUPERUSER=1 composer config repositories.packagist.org false; \\",
      "\tCOMPOSER_ALLOW_SUPERUSER=1 composer remove flarum/extension-manager --minimal-changes --update-no-dev --no-interaction --no-scripts --no-plugins --no-audit --no-progress; \\",
      "\ttest ! -e vendor/flarum/extension-manager; \\",
      "\tmkdir data; \\",
      "\tmv storage data/storage; \\",
      "\tmv public/assets data/assets; \\",
    ]);
    expect(lines).toContain("\tln -s data/storage storage; \\");
    expect(lines).toContain("\tln -s ../data/assets public/assets");
    expect(lines).toContain(`FROM ${PHP}`);
    expect(lines).toContain("COPY --from=flarum /flarum /var/www/flarum");
    expect(lines).toContain("WORKDIR /var/www/flarum");
    expect(lines).toContain("COPY config.php ./");
    expect(lines).toContain("COPY opscrew-install.php ./");
    expect(lines).toContain("COPY opscrew-health.php public/");
    // Without capabilities, a root Apache couldn't write www-data's folder.
    expect(lines.at(-1)).toBe("USER www-data");
    // Only the kept folder is the web server's to write: Flarum's code can't change itself.
    expect(lines.join("\n")).toMatch(/chown -R www-data:www-data data\b/);
    expect(lines.join("\n")).not.toMatch(/chown -R www-data:www-data (?:\.|\/var\/www\/flarum)\b/);
    // Every extraction drops the archive's owners, and nothing but `data` goes to www-data.
    const dockerfile = lines.join("\n");
    expect(dockerfile.match(/(?<=\s)tar\s[^;\n]*/g)).toEqual([
      "tar --no-same-owner -xzf /tmp/flarum.tar.gz",
    ]);
    expect(dockerfile.match(/(?:--)?chown\b[^;\n]*/g)).toEqual(["chown -R www-data:www-data data"]);
    expect(dockerfile).not.toContain("--ignore-platform-req");
    expect(lines.join("\n")).toContain(
      'docker-php-ext-install -j "$(nproc)" \\\n\t\tgd \\\n\t\tpdo_mysql \\\n\t\tzip \\',
    );
    expect(lines.join("\n")).toContain(
      'mv "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini"',
    );
    expect(lines.join("\n")).toContain("a2enmod rewrite");
    expect(lines.join("\n")).toContain(
      "sed -ri -e 's!/var/www/html!/var/www/flarum/public!g' /etc/apache2/sites-available/*.conf",
    );
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "apache-workers.conf",
      "config.php",
      "opscrew-health.php",
      "opscrew-install.php",
      "opscrew/declared.yaml",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "docker.io/library/php",
        tag: "8.4.28-apache-trixie",
        digest: PHP.split("@")[1],
      },
      composer: {
        repository: "docker.io/library/composer",
        tag: "2.11.3",
        digest: COMPOSER.split("@")[1],
      },
    });
  });

  it("serves port 80, installs Flarum in its release command and keeps one data folder", () => {
    const declared = declaredApp(generation.declared);
    expect(declared.app).toMatchObject({
      port: 80,
      healthPath: "/opscrew-health.php",
      maxBodyMb: 8,
      memoryMb: 1024,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    // The core reads the app's folder, which `storage` is relative to, from this WORKDIR.
    expect(generation.files.Dockerfile?.split("\n")).toContain("WORKDIR /var/www/flarum");
    expect(declared.app.releaseCommand).toBe(
      "/usr/local/bin/php /var/www/flarum/opscrew-install.php",
    );
    expect(declared.storage).toEqual({ files: { dir: "data" } });
    expect(declared.processes.workers).toEqual([]);
    expect(declared.services).toEqual([
      {
        kind: "mariadb",
        memoryMb: 384,
      },
    ]);
  });

  it("answers 200 only for an installed forum that can write its folders, reading no request value", () => {
    const health = generation.files["opscrew-health.php"] ?? "";
    expect(health).toContain("require dirname( __DIR__ ) . '/config.php';");
    expect(health).toContain("require dirname( __DIR__ ) . '/vendor/autoload.php';");
    expect(health).toContain("$pdo->query( 'SELECT 1 FROM users LIMIT 1' )");
    expect(health).toContain("SHOW TABLES LIKE 'opscrew_install'");
    expect(health).toContain("Flarum\\Foundation\\Application::VERSION !== $version");
    expect(health).toContain("is_writable( dirname( __DIR__ ) . '/data/' . $folder )");
    expect(health).toContain("http_response_code( 503 );");
    expect(health).not.toMatch(/\$_(?:GET|POST|REQUEST|COOKIE|SERVER)|\beval\s*\(/);
    // It prints only `ok` or `unavailable`, never the error or a setting.
    expect([...health.matchAll(/\becho\s+([^;]+);/g)].map((match) => match[1])).toEqual([
      "'unavailable'",
      "'ok'",
    ]);
  });

  it("takes the forum's address from a setting the domain fills", () => {
    expect(generation.variables.FLARUM_URL).toBe("https://forum.example.com");
    const given = run((inputs) => {
      inputs.settings = { url: "https://community.example.org", "admin-email": "a@example.com" };
    });
    expect(given.variables.FLARUM_URL).toBe("https://community.example.org");
  });

  it("creates the first administrator with a generated password, which it never prints", () => {
    expect(generation.variables).toMatchObject({
      FLARUM_ADMIN_USERNAME: "admin",
      FLARUM_ADMIN_EMAIL: "admin@example.com",
    });
    expect(generation.generatedSecrets).toEqual(["FLARUM_ADMIN_PASSWORD"]);
    const install = generation.files["opscrew-install.php"] ?? "";
    expect([...new Set(reads(install))].sort()).toEqual([
      "FLARUM_ADMIN_EMAIL",
      "FLARUM_ADMIN_PASSWORD",
      "FLARUM_ADMIN_USERNAME",
    ]);
    for (const [line] of install.matchAll(/^.*(?:\becho\b|STDERR).*$/gm))
      expect(line).not.toMatch(/PASSWORD|password/);
  });

  it("starts an install over that stopped halfway, and empties nothing else", () => {
    const install = generation.files["opscrew-install.php"] ?? "";
    // The mark is set before the first step and removed after the last.
    const at = (text: string) => install.indexOf(text);
    expect(at("$schema->create(")).toBeLessThan(at("Steps\\RunMigrations("));
    expect(at("$schema->drop( 'opscrew_install' )")).toBeGreaterThan(at("Steps\\CreateAdminUser("));
    expect(install.match(/dropAllTables/g)).toHaveLength(1);
    expect(install).toMatch(
      /if \( \$stopped \) \{\n\t\techo [^\n]+\n\t\t\$schema->dropAllTables\(\);\n/,
    );
  });

  it("changes nothing in a database that holds a forum, or part of one", () => {
    const install = generation.files["opscrew-install.php"] ?? "";
    const at = (text: string) => install.indexOf(text);
    // Only a database without any table is new.
    expect(install).toContain(
      "if ( ! $stopped && ! $users && array() !== $db->select( 'SHOW TABLES' ) ) {",
    );
    expect(at("holds only part of a Flarum forum")).toBeLessThan(at("$schema->create("));
    // More than a stopped install makes, or a finished one, is never emptied.
    expect(at("$has( 'settings', 'key', '=', 'opscrew_release' )")).toBeGreaterThan(-1);
    expect(at("$has( 'discussions', 'id', '>', 0 )")).toBeGreaterThan(-1);
    expect(at("holds a forum beside a stopped install")).toBeLessThan(at("dropAllTables"));
  });

  it("runs Flarum's own update steps, and again when one of them didn't finish", () => {
    const install = generation.files["opscrew-install.php"] ?? "";
    expect(install).toContain("array( 'migrate', 'assets:publish', 'cache:clear' )");
    // `assets:publish` needs more than PHP's default 128 MB.
    expect(install).toContain("'php -d memory_limit=512M flarum '");
    // `migrate` writes Flarum's version first, so the finished release is recorded apart from it.
    expect(install.match(/\$finished\(\);\n/g)).toHaveLength(2);
    expect(install).toContain("array( 'version', 'opscrew_release' )");
  });

  it("reads the core's database names and the address in config.php, and nothing else", () => {
    const config = generation.files["config.php"] ?? "";
    expect([...new Set(reads(config))].sort()).toEqual(
      [
        "DATABASE_URL",
        "DB_HOST",
        "DB_NAME",
        "DB_PASSWORD",
        "DB_PORT",
        "DB_USER",
        "FLARUM_URL",
      ].sort(),
    );
    // DB_* only when DB_HOST is set, else only DATABASE_URL: the two never mix.
    expect(config).toMatch(
      /if \( '' !== \(string\) getenv\( 'DB_HOST' \) \) \{[^}]*\} else \{[^}]*'DATABASE_URL'/,
    );
    expect(config).toContain("'debug'    => false,");
    expect(config).toContain("'driver'         => 'mariadb',");
    expect(config).toContain("'url'      => (string) getenv( 'FLARUM_URL' ),");
    expect(config).toContain("'poweredByHeader' => false,");
    expect(config).not.toMatch(
      /\beval\s*\(|\$_(?:GET|POST|REQUEST|COOKIE|SERVER)|\becho\b|\bprint\b/,
    );
  });

  it("caps Apache's workers for its memory, saying what fits", () => {
    expect(generation.files["apache-workers.conf"]).toContain(
      "16 workers of about 60 MB fit the recommended 1024 MB; the 512 MB minimum assumes light",
    );
    expect(generation.files["apache-workers.conf"]).toMatch(
      /<IfModule mpm_prefork_module>\s*MaxRequestWorkers 16\s*<\/IfModule>/,
    );
  });

  it("refuses SMTP inputs, which it doesn't take yet", () => {
    const refused = generate(
      entry.template,
      entry.files,
      {
        ...entry.sampleInputs,
        smtp: { host: "smtp.example.com", port: 587, tls: "starttls", from: "forum@example.com" },
      },
      CATALOG,
    );
    expect(refused.ok).toBe(false);
  });

  it("passes the core check", () => {
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("reports no blockers: one kept folder, and Composer only as a build stage", () => {
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(generation.requirements).toEqual({ resources: entry.template.resources });
  });
});
