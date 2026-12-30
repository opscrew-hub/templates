import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
// What the fake start hands over as the generated password and the one made for the install.
const REAL = "secret";
const THROWAWAY = "throwaway";
const IMAGE =
  "docker.io/library/nextcloud@sha256:8c1f902eaa3790823facb734357a6697d606ef483a19a9db2b4999635085cfe1";

let entry: CatalogEntry;
let generation: Generation;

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

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/nextcloud"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Nextcloud template");
  entry = found;
  generation = run();
});

describe("the Nextcloud template", () => {
  it("validates as a files template that is still an example, with AGPL-3.0-or-later and optional SMTP", () => {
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
      "COPY --chown=root:root --chmod=0755 opscrew-foreign /usr/local/bin/opscrew-foreign",
      "COPY --chown=root:root --chmod=0755 before-starting.sh /docker-entrypoint-hooks.d/before-starting/",
      "COPY --chown=root:root --chmod=0644 opscrew-config /usr/src/nextcloud/config/zz-opscrew.config.php",
      "RUN touch /usr/local/etc/php/conf.d/redis-session.ini \\",
      "  && chown www-data /usr/local/etc/php/conf.d/redis-session.ini",
      "USER www-data",
      "WORKDIR /var/www",
      'ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]',
      'CMD ["apache2-foreground"]',
    ]);
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "before-starting.sh",
      "opscrew-config",
      "opscrew-database",
      "opscrew-entrypoint.sh",
      "opscrew-foreign",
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

  it("serves port 80 with /status.php, pairs with PostgreSQL and a cache, and reports no blockers", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 80,
      healthPath: "/status.php",
      maxBodyMb: 512,
      memoryMb: 1024,
      single: true,
      healthTimeoutSeconds: 300,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).storage).toEqual({
      files: { dir: "html", snapshot: "live" },
    });
    expect(declaredApp(generation.declared).services).toEqual([
      { kind: "postgres", memoryMb: 512 },
      { kind: "valkey", memoryMb: 128, options: { mode: "cache" } },
    ]);
    expect(declaredApp(generation.declared).security).toEqual({ probeRule: "root" });
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared, "0.2.18")).toEqual({ ok: true });
  });

  it("runs the background jobs in a worker of the same image", () => {
    expect(declaredApp(generation.declared).processes.workers).toEqual([
      // As long as an upgrade waits for them (opscrew-entrypoint.sh).
      { name: "jobs", command: "jobs", memoryMb: 640, stopGraceSeconds: 120 },
    ]);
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

  // The release command, and Nextcloud's `occ` run by full path; the jobs and the site come after.
  it("gives OpsCrew's one-off commands the cache too", () => {
    const ran = spawnSync(
      SH,
      [
        "-c",
        generation.files["opscrew-entrypoint.sh"] ?? "",
        "opscrew-entrypoint.sh",
        "sh",
        "-c",
        'echo "$REDIS_HOST $REDIS_HOST_PORT $REDIS_HOST_PASSWORD"',
      ],
      { env: { ...process.env, REDIS_URL: `redis://:${REAL}@cache:6379` }, encoding: "utf8" },
    );
    expect([ran.stdout, ran.stderr]).toEqual([`cache 6379 ${REAL}\n`, ""]);
  });

  it("keeps the file locks and the failed sign-ins in the database, not in the cache", () => {
    const config = generation.files["opscrew-config"] ?? "";
    expect(config).toMatch(/^<\?php\n/);
    expect(config).toContain("'memcache.locking' => '',");
    expect(config).toContain("'auth.bruteforce.protection.force.database' => true,");
  });

  it("puts that configuration back at each start, but never into an empty `config`", () => {
    const { dir, script, path } = finishedSite('case "$2" in *version_compare*) exit 1 ;; esac');
    const ours = `${dir}/site/config/zz-opscrew.config.php`;
    try {
      writeFileSync(ours, "older");
      spawnSync(SH, ["-c", `${path}\nsh ${script} apache2-foreground`]);
      expect(readFileSync(ours, "utf8")).toBe("ours");
      // A new site: the image fills an empty `config` with its own files, this one among them.
      rmSync(`${dir}/site`, { recursive: true });
      mkdirSync(`${dir}/site/config`, { recursive: true });
      const php = '#!/bin/sh\ncase "$2" in *random_bytes*) echo throwaway ;; *) exit 3 ;; esac\n';
      writeFileSync(`${dir}/bin/php`, php, { mode: 0o755 });
      writeFileSync(`${dir}/bin/opscrew-database`, "#!/bin/sh\nexit 10\n", { mode: 0o755 });
      const env = { ...process.env, NEXTCLOUD_ADMIN_USER: "admin", NEXTCLOUD_ADMIN_PASSWORD: REAL };
      rmSync(`${dir}/ran`);
      spawnSync(SH, ["-c", `${path}\nsh ${script} apache2-foreground`], { env });
      expect(readFileSync(`${dir}/ran`, "utf8")).toBe("entrypoint\n");
      expect(existsSync(ours)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("empties the database only after everything that isn't a stopped install's was refused", () => {
    const database = generation.files["opscrew-database"] ?? "";
    expect(database.match(/DROP TABLE public/g)).toHaveLength(1);
    expect(database.indexOf("DROP TABLE public")).toBeGreaterThan(
      database.indexOf("so nothing was installed or removed"),
    );
  });

  const START = "opscrew-database start";
  const COMPLETE = "<?php $CONFIG = ['installed' => true];";
  it.each<[string, Record<string, string | null>, number, string[], string[]]>([
    [
      "removes nothing from an administrator's folder beside an empty database",
      { "data/admin/files/x": "mine" },
      1,
      [`${START} used`],
      [],
    ],
    [
      "removes nothing from another account's folder after a stopped install",
      { "config/config.php": "<?php", "data/ana": null, "data/admin": null },
      1,
      [`${START} used`],
      [],
    ],
    [
      "keeps a folder beside `data`, which the image's install would delete",
      { "data-old/x": "mine" },
      1,
      [],
      [],
    ],
    [
      "keeps a folder beside `data` after a stopped install",
      { "data-old/x": "mine", "config/config.php": "<?php", "data/admin": null },
      1,
      [],
      [],
    ],
    ["keeps a hidden file beside `data`", { ".own": "mine" }, 1, [], []],
    ["keeps a file inside an app of the image", { "apps/files/x": "mine" }, 1, [], []],
    [
      "stops when a complete configuration has no version.php, which the image takes for a new site",
      { "config/config.php": COMPLETE, "data/ana/files/x": "mine" },
      0,
      [],
      [],
    ],
    ["removes no file it doesn't know", { "data/owncloud.db": "" }, 1, [`${START} used`], []],
    [
      "removes nothing beside a database that holds other tables",
      { "version.php": "1" },
      1,
      [`${START} empty`],
      [],
    ],
    [
      "removes no configuration that can't be read",
      { "config/config.php": "broken", "data/admin": null },
      1,
      [`${START} used`],
      [],
    ],
    [
      "lets a complete configuration win, whatever the database step would answer",
      { "config/config.php": COMPLETE, "version.php": "1", "data/ana/files/x": "mine" },
      11,
      ["entrypoint secret"],
      [],
    ],
    [
      "installs in an empty place, with a throwaway password",
      { "version.php": "1", data: null },
      10,
      [`${START} empty`, "entrypoint throwaway"],
      ["version.php"],
    ],
    [
      "empties what a stopped install left, and installs again",
      {
        "config/config.php": "<?php",
        "config/apps.config.php": "",
        "data/.ncdata": "",
        "data/nextcloud.log": "",
        "data/appdata_1/x": "",
        "data/admin": null,
        "version.php": "1",
      },
      11,
      [`${START} partial`, "entrypoint throwaway"],
      [
        "config/config.php",
        "data/.ncdata",
        "data/nextcloud.log",
        "data/appdata_1/x",
        "data/admin",
        "version.php",
      ],
    ],
  ])("%s", (_case, files, databaseExit, expected, removed) => {
    const dir = mkdtempSync(join(tmpdir(), "nextcloud-start-")).replaceAll("\\", "/");
    const site = `${dir}/site`;
    try {
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(content === null ? `${site}/${path}` : dirname(`${site}/${path}`), {
          recursive: true,
        });
        if (content !== null) writeFileSync(`${site}/${path}`, content);
      }
      for (const own of ["config", "data", "apps/files"]) {
        mkdirSync(`${dir}/image/${own}`, { recursive: true });
      }
      writeFileSync(`${dir}/image/version.php`, "2");
      writeFileSync(`${dir}/image/config/zz-opscrew.config.php`, "ours");
      mkdirSync(`${dir}/bin`);
      // Answers the script's questions: is this an upgrade, is config.php complete, a random password.
      writeFileSync(
        `${dir}/bin/php`,
        `#!/bin/sh
case "$2" in
  *version_compare*) exit 1 ;;
  *random_bytes*) echo throwaway ;;
  *) grep -q "'installed' => true" config/config.php && exit 0
     grep -q broken config/config.php && exit 255
     exit 3 ;;
esac
`,
        { mode: 0o755 },
      );
      // What the image's rsync would delete: here, every file the image doesn't bring.
      writeFileSync(
        `${dir}/bin/rsync`,
        `#!/bin/sh
find . -type f | sed 's,^./,,' | grep -v '^\\(config\\|data\\|custom_apps\\|themes\\)/' |
  while read -r file; do [ -e "${dir}/image/$file" ] || echo "*deleting   $file"; done
`,
        { mode: 0o755 },
      );
      writeFileSync(`${dir}/bin/opscrew-foreign`, "#!/bin/sh\nsed -n '1s/^.deleting *//p'\n", {
        mode: 0o755,
      });
      writeFileSync(
        `${dir}/bin/opscrew-database`,
        `#!/bin/sh\necho "opscrew-database $*" >> ${dir}/ran\nexit ${databaseExit}\n`,
        { mode: 0o755 },
      );
      writeFileSync(
        `${dir}/bin/entrypoint`,
        `#!/bin/sh\necho "entrypoint $NEXTCLOUD_ADMIN_PASSWORD" >> ${dir}/ran\n`,
        { mode: 0o755 },
      );
      const script = (generation.files["opscrew-entrypoint.sh"] ?? "")
        .replaceAll("/var/www/html", site)
        .replaceAll("/usr/src/nextcloud", `${dir}/image`)
        .replaceAll("/usr/local/bin/", "")
        .replaceAll("/tmp/opscrew-rsync", `${dir}/deletes`)
        .replaceAll("exec /entrypoint.sh", "exec entrypoint")
        .replaceAll("-user www-data", '-user "$(id -un)"');
      // Twice: a container that stops is started again.
      for (const _start of [1, 2]) {
        rmSync(`${dir}/ran`, { force: true });
        spawnSync(
          SH,
          ["-c", `PATH="$(cd '${dir}/bin' && pwd):$PATH"\n${script}`, "sh", "apache2"],
          {
            env: {
              ...process.env,
              NEXTCLOUD_ADMIN_USER: "admin",
              NEXTCLOUD_ADMIN_PASSWORD: REAL,
            },
          },
        );
        if (_start === 1) {
          const ran = existsSync(`${dir}/ran`) ? readFileSync(`${dir}/ran`, "utf8") : "";
          expect(ran.split("\n").filter(Boolean)).toEqual(expected);
        }
      }
      for (const path of Object.keys(files)) {
        expect([path, existsSync(`${site}/${path}`)]).toEqual([path, !removed.includes(path)]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** The entrypoint on a finished site in a temporary folder, with fakes for what the image has. */
  function finishedSite(php: string): { dir: string; script: string; path: string } {
    const dir = mkdtempSync(join(tmpdir(), "nextcloud-site-")).replaceAll("\\", "/");
    mkdirSync(`${dir}/site/config`, { recursive: true });
    writeFileSync(`${dir}/site/config/config.php`, COMPLETE);
    writeFileSync(`${dir}/site/version.php`, "1");
    mkdirSync(`${dir}/image/config`, { recursive: true });
    writeFileSync(`${dir}/image/config/zz-opscrew.config.php`, "ours");
    mkdirSync(`${dir}/bin`);
    const fakes = {
      php,
      rsync: "",
      "opscrew-foreign": "",
      // `flock -n -E 0 <file> <command>` and `flock --timeout <seconds> <file> <command>`.
      flock: `[ "$1" != -n ] || shift\nshift 2\necho "lock $1" >> ${dir}/ran\nshift\nexec "$@"`,
      entrypoint: `[ ! -e config/opscrew-upgrading ] || echo marked >> ${dir}/ran\necho entrypoint >> ${dir}/ran`,
    };
    for (const [name, body] of Object.entries(fakes)) {
      writeFileSync(`${dir}/bin/${name}`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }
    const script = `${dir}/entrypoint.sh`;
    writeFileSync(
      script,
      (generation.files["opscrew-entrypoint.sh"] ?? "")
        .replaceAll("/var/www/html", `${dir}/site`)
        .replaceAll("/usr/src/nextcloud", `${dir}/image`)
        .replaceAll("/usr/local/bin/", "")
        .replaceAll("/tmp/opscrew-rsync", `${dir}/deletes`)
        .replaceAll("exec /entrypoint.sh", "exec entrypoint")
        .replaceAll("-user www-data", '-user "$(id -un)"'),
    );
    return { dir, script, path: `PATH="$(cd '${dir}/bin' && pwd):$PATH"` };
  }

  it.each([
    [
      "marks an upgrade before the image starts it, and waits for the background jobs",
      false,
      0,
      ["lock config/opscrew-jobs.lock", "marked", "entrypoint"],
    ],
    [
      "waits for the background jobs also when an upgrade goes on",
      true,
      0,
      ["lock config/opscrew-jobs.lock", "marked", "entrypoint"],
    ],
    ["leaves no mark for an upgrade the image refuses, or for none", false, 1, ["entrypoint"]],
  ])("%s", (_case, marked, upgrades, expected) => {
    const { dir, script, path } = finishedSite(
      `case "$2" in *version_compare*) exit ${upgrades} ;; esac`,
    );
    if (marked) writeFileSync(`${dir}/site/config/opscrew-upgrading`, "");
    try {
      spawnSync(SH, ["-c", `${path}\nsh ${script} apache2-foreground`]);
      expect(readFileSync(`${dir}/ran`, "utf8").trim().split("\n")).toEqual(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["takes its mark back when it is stopped while it waits for the background jobs", false],
    ["keeps the mark of an upgrade that had begun when it is stopped", true],
  ])("%s", (_case, marked) => {
    const { dir, script, path } = finishedSite('case "$2" in *version_compare*) exit 0 ;; esac');
    const mark = `${dir}/site/config/opscrew-upgrading`;
    try {
      // The jobs' lock is taken.
      writeFileSync(`${dir}/bin/flock`, `#!/bin/sh\n: > ${dir}/waits\nexec sleep 20\n`, {
        mode: 0o755,
      });
      if (marked) writeFileSync(mark, "");
      const ran = spawnSync(SH, [
        "-c",
        `${path}\nsh ${script} apache2-foreground &\nstart=$!\nuntil [ -e ${dir}/waits ]; do sleep 0.1; done\n[ -e ${mark} ] && echo marked\nkill -TERM "$start"\nwait "$start"\necho "exit $?"`,
      ]).stdout.toString();
      expect(ran).toBe("marked\nexit 143\n");
      expect(existsSync(mark)).toBe(marked);
      expect(existsSync(`${dir}/ran`)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // With the real php, rsync and flock, as the image has them; Windows doesn't.
  it.skipIf(process.platform === "win32").each([
    ["upgrades a site whose old files the new version dropped", {}, undefined],
    [
      "keeps a data folder beside `data` that config.php names",
      { "files/ana/x": "mine" },
      "files/ana/x",
    ],
    ["keeps a hidden file at an upgrade", { ".own": "mine" }, ".own"],
    ["keeps a file inside an app at an upgrade", { "apps/old/own": "mine" }, "apps/old/own"],
    ["keeps an app beside the image's at an upgrade", { "apps/own/x": "mine" }, "apps/own/x"],
    ["ignores what a killed rsync left", { "core/.new.php.Ab12Cd": "half" }, undefined],
  ])("%s", (_case, own: Record<string, string>, named) => {
    const dir = mkdtempSync(join(tmpdir(), "nextcloud-foreign-"));
    const write = (files: Record<string, string>) => {
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(`${dir}/${path}`), { recursive: true });
        writeFileSync(`${dir}/${path}`, content);
      }
    };
    try {
      write({
        "image/version.php": "<?php $OC_Version = [35, 0, 4, 1];",
        "image/core/new.php": "",
        "image/config/zz-opscrew.config.php": "ours",
        "image/apps/files/x.php": "",
        exclude: "/config/\n/data/\n/custom_apps/\n/themes/\n/version.php\n",
        "site/version.php": "<?php $OC_Version = [34, 0, 0, 1];",
        "site/config/config.php": `${COMPLETE} $CONFIG["datadirectory"] = "${dir}/site/files";`,
        "site/data/x": "mine",
        "site/core/shipped.json": '{"shippedApps":["old"]}',
        "site/core/signature.json": '{"hashes":{"core/shipped.json":"","core/dropped.php":""}}',
        "site/core/dropped.php": "",
        "site/apps/old/appinfo/signature.json": '{"hashes":{"lib/old.php":""}}',
        "site/apps/old/lib/old.php": "",
        "opscrew-foreign": (generation.files["opscrew-foreign"] ?? "").replaceAll(
          "/usr/src/nextcloud",
          `${dir}/image`,
        ),
        ...Object.fromEntries(Object.entries(own).map(([path, text]) => [`site/${path}`, text])),
      });
      const script = (generation.files["opscrew-entrypoint.sh"] ?? "")
        .replaceAll("/var/www/html", `${dir}/site`)
        .replaceAll("/usr/src/nextcloud", `${dir}/image`)
        .replaceAll("/upgrade.exclude", `${dir}/exclude`)
        .replaceAll("/usr/local/bin/opscrew-foreign", `php ${dir}/opscrew-foreign`)
        .replaceAll("/tmp/opscrew-rsync", `${dir}/deletes`)
        .replaceAll("exec /entrypoint.sh", "exec echo started")
        .replaceAll("-user www-data", '-user "$(id -un)"');
      const ran = spawnSync(SH, ["-c", script, "sh", "apache2-foreground"], { encoding: "utf8" });
      if (named === undefined) {
        expect([ran.stdout, ran.stderr]).toEqual(["started apache2-foreground\n", ""]);
      } else {
        expect([ran.stdout, ran.status]).toEqual(["", 1]);
        expect(ran.stderr).toContain(`a file that isn't its own: ${named}\n`);
      }
      expect(existsSync(`${dir}/site/config/opscrew-upgrading`)).toBe(named === undefined);
      for (const path of Object.keys(own)) expect(existsSync(`${dir}/site/${path}`)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lets the background jobs that run finish at a stop, and starts none during an upgrade", () => {
    const { dir, script, path } = finishedSite(
      'case "$1" in -f) echo started >> ../ran; sleep 2; echo finished >> ../ran ;; esac',
    );
    const work = (after: number) =>
      spawnSync(SH, [
        "-c",
        `${path}\nsh ${script} jobs &\nworker=$!\nsleep ${after}\nkill -TERM "$worker"\nwait "$worker"\necho "exit $?"`,
      ]).stdout.toString();
    try {
      expect(work(1)).toContain("exit 0");
      const lock = "lock config/opscrew-jobs.lock";
      expect(readFileSync(`${dir}/ran`, "utf8").trim().split("\n")).toEqual([
        lock,
        "started",
        "finished",
      ]);
      rmSync(`${dir}/ran`);
      writeFileSync(`${dir}/site/config/opscrew-upgrading`, "");
      expect(work(1)).toContain("exit 0");
      expect(readFileSync(`${dir}/ran`, "utf8").trim()).toBe(lock);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it.each([
    [
      "finishes an upgrade that was stopped halfway",
      true,
      "",
      ["maintenance:mode", "upgrade", "installing", "installed"],
      false,
    ],
    [
      "keeps the mark when the upgrade fails again",
      true,
      "upgrade",
      ["maintenance:mode", "upgrade"],
      true,
    ],
    ["upgrades nothing without the mark", false, "", ["installing", "installed"], false],
    [
      "finishes a first install, with the real password outside the arguments",
      false,
      "first",
      ["installing", "config:system:set", "user:resetpassword secret", "installed"],
      false,
    ],
  ])("%s", (_case, marked, failing, commands, markedAfter) => {
    const dir = mkdtempSync(join(tmpdir(), "nextcloud-upgrade-")).replaceAll("\\", "/");
    try {
      const mark = `${dir}/config/opscrew-upgrading`;
      mkdirSync(`${dir}/config`);
      if (marked) writeFileSync(mark, "");
      writeFileSync(
        `${dir}/php`,
        `#!/bin/sh
echo "$2\${NC_PASS:+ $NC_PASS}" >> ran
[ "$2 $FAILING" != "installing first" ] || exit 10
[ "$2" != "$FAILING" ]
`,
        { mode: 0o755 },
      );
      const script = (generation.files["before-starting.sh"] ?? "")
        .replaceAll("/var/www/html", dir)
        .replaceAll("/usr/local/bin/opscrew-database", "php opscrew-database");
      const ran = spawnSync(SH, ["-c", `PATH="$PWD:$PATH"\n${script}`], {
        cwd: dir,
        env: {
          ...process.env,
          FAILING: failing,
          NEXTCLOUD_TRUSTED_DOMAINS: "files.example.com",
          NEXTCLOUD_ADMIN_USER: "admin",
          NEXTCLOUD_ADMIN_PASSWORD: THROWAWAY,
          OPSCREW_ADMIN_PASSWORD: REAL,
        },
      });
      const done = existsSync(`${dir}/ran`) ? readFileSync(`${dir}/ran`, "utf8") : "";
      expect(done.split("\n").filter(Boolean)).toEqual(commands);
      expect(ran.status === 0).toBe(failing !== "upgrade");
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
    expect(coreCheck(withoutSmtp.declared, "0.2.18")).toEqual({ ok: true });
  });
});
