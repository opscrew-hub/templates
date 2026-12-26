import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const GIT_SH = "C:\\Program Files\\Git\\bin\\sh.exe";
const SH = process.platform === "win32" && existsSync(GIT_SH) ? GIT_SH : "sh";
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };
const IMAGE =
  "docker.io/library/nextcloud@sha256:8c1f902eaa3790823facb734357a6697d606ef483a19a9db2b4999635085cfe1";

let entry: CatalogEntry;
let generation: Generation;

function run(change: (inputs: Record<string, unknown>) => void = () => {}): Generation {
  const inputs = structuredClone(entry.sampleInputs) as Record<string, unknown>;
  change(inputs);
  const generated = generate(entry.template, entry.files, inputs, CATALOG);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  return generated.generation;
}

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/nextcloud"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Nextcloud template");
  entry = found;
  generation = run();
});

describe("the Nextcloud template", () => {
  it("validates as a files template not offered yet, with AGPL-3.0-or-later and optional SMTP", () => {
    expect(entry.template.id).toBe("nextcloud");
    expect(entry.template.stage).toBe("example");
    expect(entry.template.category).toBe("files");
    expect(entry.template.version).toBe("35.0.4");
    expect(entry.template.upstream.licence).toBe("AGPL-3.0-or-later");
    expect(entry.template.smtp?.need).toBe("optional");
  });

  it("generates a pinned Dockerfile at WORKDIR /var/www keeping /var/www/html", () => {
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      `FROM ${IMAGE}`,
      "COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh /usr/local/bin/opscrew-entrypoint.sh",
      "COPY --chown=root:root --chmod=0755 opscrew-database /usr/local/bin/opscrew-database",
      "COPY --chown=root:root --chmod=0755 before-starting.sh /docker-entrypoint-hooks.d/before-starting/",
      "USER www-data",
      "WORKDIR /var/www",
      'ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]',
      'CMD ["apache2-foreground"]',
    ]);
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "before-starting.sh",
      "opscrew-database",
      "opscrew-entrypoint.sh",
      "opscrew/declared.yaml",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "docker.io/library/nextcloud",
        tag: "35.0.4-apache",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 80 with /status.php, pairs with PostgreSQL, and reports no blockers", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 80,
      healthPath: "/status.php",
      maxBodyMb: 512,
      memoryMb: 1024,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).storage).toEqual({ files: { dir: "html" } });
    expect(declaredApp(generation.declared).services).toEqual([
      { kind: "postgres", memoryMb: 512 },
    ]);
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("generates the vaulted admin password and bridges PostgreSQL, Valkey and SMTP", () => {
    expect(generation.generatedSecrets).toEqual(["NEXTCLOUD_ADMIN_PASSWORD"]);
    expect(generation.variables).toEqual({
      NEXTCLOUD_TRUSTED_DOMAINS: "files.example.com",
      OVERWRITECLIURL: "https://files.example.com",
      NEXTCLOUD_ADMIN_USER: "admin",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "587",
      SMTP_TLS: "starttls",
      SMTP_FROM: "nextcloud@example.com",
    });

    const entrypoint = generation.files["opscrew-entrypoint.sh"] ?? "";
    expect(entrypoint).not.toMatch(/set\s+-[a-z]*x/);
    expect(entrypoint).toContain("export OVERWRITEPROTOCOL=https");
    expect(entrypoint).toContain("export POSTGRES_HOST=");
    expect(entrypoint).toContain("export REDIS_HOST=");
    expect(entrypoint).toContain("export MAIL_FROM_ADDRESS=");
    expect(entrypoint).toContain("export MAIL_DOMAIN=");
    expect(entrypoint).toContain("cd /var/www/html");
    expect(entrypoint).toContain('exec /entrypoint.sh "$@"');
  });

  it("lets the login Nextcloud runs with make tables, before each version starts", () => {
    expect(declaredApp(generation.declared).app.releaseCommand).toBe(
      "/usr/local/bin/opscrew-database release",
    );
    expect(generation.files["opscrew-database"]).toContain(
      "GRANT USAGE, CREATE ON SCHEMA public TO app_runtime;",
    );
    // A server passes the command to the entrypoint, a Portainer stack inside `sh -c`.
    expect(generation.files["opscrew-entrypoint.sh"]).toContain('sh | /*) exec "$@" ;;');
  });

  it("installs again after a first install that was stopped, and never over a used database", () => {
    const entrypoint = generation.files["opscrew-entrypoint.sh"] ?? "";
    const start = entrypoint.indexOf('/usr/local/bin/opscrew-database start "$finished"');
    const again = entrypoint.indexOf("11) rm -rf version.php config/config.php data ;;");
    expect(start).toBeGreaterThan(0);
    expect(again).toBeGreaterThan(start);
    expect(again).toBeLessThan(entrypoint.indexOf('exec /entrypoint.sh "$@"'));
    // Only the mark of an unfinished install lets it drop tables, and it goes before Nextcloud answers.
    const database = generation.files["opscrew-database"] ?? "";
    expect(database.match(/DROP TABLE public/g)).toHaveLength(1);
    expect(database.indexOf("DROP TABLE public")).toBeGreaterThan(
      database.indexOf("if ($has('opscrew\\_installing'))"),
    );
    expect(generation.files["before-starting.sh"]).toMatch(/opscrew-database installed\n$/);
  });

  it("marks an upgrade before the image starts it", () => {
    const entrypoint = generation.files["opscrew-entrypoint.sh"] ?? "";
    const mark = entrypoint.indexOf("touch config/opscrew-upgrading");
    expect(mark).toBeGreaterThan(entrypoint.indexOf("cmp -s version.php /usr/src/nextcloud/"));
    expect(mark).toBeLessThan(entrypoint.indexOf('exec /entrypoint.sh "$@"'));
  });

  it.each([
    [
      "finishes an upgrade that was stopped halfway",
      true,
      "",
      ["maintenance:mode", "upgrade", "installed"],
      false,
    ],
    [
      "keeps the mark when the upgrade fails again",
      true,
      "upgrade",
      ["maintenance:mode", "upgrade"],
      true,
    ],
    ["upgrades nothing without the mark", false, "", ["installed"], false],
  ])("%s", (_case, marked, failing, commands, markedAfter) => {
    const dir = mkdtempSync(join(tmpdir(), "nextcloud-upgrade-")).replaceAll("\\", "/");
    try {
      const mark = `${dir}/config/opscrew-upgrading`;
      mkdirSync(`${dir}/config`);
      if (marked) writeFileSync(mark, "");
      writeFileSync(`${dir}/php`, '#!/bin/sh\necho "$2" >> ran\n[ "$2" != "$FAILING" ]\n', {
        mode: 0o755,
      });
      const script = (generation.files["before-starting.sh"] ?? "")
        .replaceAll("/var/www/html", dir)
        .replace("/usr/local/bin/opscrew-database", "php opscrew-database");
      const ran = spawnSync(SH, ["-c", `PATH="$PWD:$PATH"\n${script}`], {
        cwd: dir,
        env: { ...process.env, FAILING: failing },
      });
      const done = existsSync(`${dir}/ran`) ? readFileSync(`${dir}/ran`, "utf8") : "";
      expect(done.split("\n").filter(Boolean)).toEqual(commands);
      expect(ran.status === 0).toBe(failing === "");
      expect(existsSync(mark)).toBe(markedAfter);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("generates cleanly when optional SMTP is omitted", () => {
    const withoutSmtp = run((inputs) => {
      delete inputs.smtp;
    });
    expect(withoutSmtp.variables).toEqual({
      NEXTCLOUD_TRUSTED_DOMAINS: "files.example.com",
      OVERWRITECLIURL: "https://files.example.com",
      NEXTCLOUD_ADMIN_USER: "admin",
    });
    expect(coreCheck(withoutSmtp.declared)).toEqual({ ok: true });
  });
});
