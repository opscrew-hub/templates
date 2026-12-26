import { execFile, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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

const execFileAsync = promisify(execFile);

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const GIT_SH = "C:\\Program Files\\Git\\bin\\sh.exe";
const SH = process.platform === "win32" && existsSync(GIT_SH) ? GIT_SH : "sh";
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567", coreVersion: "0.2.18" };
const APP_IMAGE =
  "ghcr.io/paperless-ngx/paperless-ngx@sha256:51992fd0d2b070a52c55b389025ee13d80991f05828f3c07b360e15d6a58b517";
const BROKER_IMAGE =
  "docker.io/valkey/valkey@sha256:63acba13b60aa26caba528dd1db935fc635607daf043cd49f76162187059784c";
// Runs `read_address` alone, with stand-ins for the Django parts the file imports.
const READ_ADDRESS = `
import json, sys
from unittest.mock import MagicMock
for name in ("asgiref", "asgiref.sync", "django", "django.apps", "django.conf", "django.utils", "django.utils.decorators"):
    sys.modules[name] = MagicMock()
sys.modules["django.apps"].AppConfig = object
given = json.load(sys.stdin)
module = {}
exec(given["file"], module)
module["read_address"](given["meta"])
print(given["meta"]["REMOTE_ADDR"])
`;

let entry: CatalogEntry;
let generation: Generation;

function run(
  change: (inputs: Record<string, unknown>) => void = () => {},
  catalog: { commit: string; coreVersion?: string } = CATALOG,
): Generation {
  const inputs = structuredClone(entry.sampleInputs) as Record<string, unknown>;
  change(inputs);
  const generated = generate(entry.template, entry.files, inputs, catalog);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  return generated.generation;
}

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/paperless-ngx"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the paperless-ngx template");
  entry = found;
  generation = run();
});

describe("the paperless-ngx template", () => {
  it("validates as an available files template with optional SMTP and GPL-3.0-only licence", () => {
    expect(entry.template.id).toBe("paperless-ngx");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("files");
    expect(entry.template.version).toBe("3.6.3");
    expect(entry.template.smtp?.need).toBe("optional");
    expect(entry.template.upstream.licence).toBe("GPL-3.0-only");
    expect(entry.template.actions).toEqual(["deploy", "upgrade", "logs", "restore", "destroy"]);
  });

  it("generates a rootless Dockerfile pinned to the multi-arch image with consolidated storage at WORKDIR /usr/src/paperless", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile).toContain(`FROM ${APP_IMAGE}`);
    expect(dockerfile).toContain("chown -R root:root /usr/src/paperless/src");
    // The image skips this at start for a container that isn't root's; built in, it starts in time.
    expect(dockerfile).toMatch(/init-compile-bytecode\/run\n[\s\S]*USER paperless\n/);
    expect(dockerfile).toContain("USER paperless");
    expect(dockerfile).toContain("WORKDIR /usr/src/paperless");
    expect(dockerfile).toContain("PAPERLESS_DATA_DIR=/usr/src/paperless/storage/data");
    expect(dockerfile).toContain("PAPERLESS_MEDIA_ROOT=/usr/src/paperless/storage/media");
    expect(dockerfile).toContain("PAPERLESS_CONSUMPTION_DIR=/usr/src/paperless/storage/consume");
    expect(dockerfile).toContain("PAPERLESS_ACCOUNT_ALLOW_SIGNUPS=false");
    // The visitor's address: its own settings for that refuse sign-ins without the header they name.
    expect(dockerfile).toContain("opscrew_visitor.py /usr/src/paperless/src/opscrew_visitor.py");
    expect(dockerfile).not.toContain("PAPERLESS_ALLAUTH_TRUSTED");
    expect(generation.files["opscrew-env.sh"]).toContain("opscrew_visitor.VisitorConfig");
    expect(dockerfile).toContain("PAPERLESS_ENABLE_UPDATE_CHECK=false");
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "opscrew-entrypoint.sh",
      "opscrew-env.sh",
      "opscrew-init-index.sh",
      "opscrew-release.sh",
      "opscrew/declared.yaml",
      "opscrew_visitor.py",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "ghcr.io/paperless-ngx/paperless-ngx",
        tag: "3.6.3",
        digest: APP_IMAGE.split("@")[1],
      },
      broker: {
        repository: "docker.io/valkey/valkey",
        tag: "9.2.2-alpine",
        digest: BROKER_IMAGE.split("@")[1],
      },
    });
  });

  // `python` too: on Windows `python3` is often only a link to the store.
  const python = ["python3", "python"].find((name) => spawnSync(name, ["-c", ""]).status === 0);

  it.skipIf(python === undefined && process.env.CI === undefined).each([
    ["a server", "8.8.4.4, 172.19.0.2", "8.8.4.4"],
    ["a Portainer", "8.8.4.4", "8.8.4.4"],
    ["an address before the visitor's", "1.1.1.1, 8.8.4.4, 192.168.1.2", "8.8.4.4"],
    ["a visitor at home", "192.168.1.5, 172.19.0.2", "192.168.1.5"],
    ["an unreadable address", "x, 172.19.0.2", "172.19.0.2"],
    ["no header", undefined, "172.19.0.3"],
  ])("reads the visitor's address: %s", (_case, header, address) => {
    const ran = spawnSync(python ?? "python3", ["-c", READ_ADDRESS], {
      encoding: "utf8",
      input: JSON.stringify({
        file: generation.files["opscrew_visitor.py"],
        meta: { REMOTE_ADDR: "172.19.0.3", HTTP_X_FORWARDED_FOR: header },
      }),
    });
    expect({ out: ran.stdout.trim(), err: ran.stderr }).toEqual({ out: address, err: "" });
  });

  it("serves port 8000 with /accounts/login/ and pairs with PostgreSQL, migrated by the release command", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 8000,
      healthPath: "/accounts/login/",
      releaseCommand: "/usr/local/bin/opscrew-release.sh",
      maxBodyMb: 100,
      memoryMb: 2048,
      healthTimeoutSeconds: 300,
      single: true,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).services).toEqual([
      { kind: "postgres", memoryMb: 512 },
    ]);
    expect(coreCheck(generation.declared, "0.2.18")).toEqual({ ok: true });
    // Only the release command's login may change the schema, so a start no longer does these.
    expect(generation.files.Dockerfile).toContain(
      "for step in init-migrations init-superuser init-system-checks; do",
    );
  });

  it("checks the database's schema at each start, in the search index step", () => {
    expect(generation.files.Dockerfile).toContain(
      "opscrew-init-index.sh /etc/s6-overlay/s6-rc.d/init-search-index/run\n",
    );
    const step = generation.files["opscrew-init-index.sh"] ?? "";
    expect(step).toMatch(/^#!\/command\/with-contenv \/usr\/bin\/bash\n/);
    expect(step.indexOf('"migrate", "--check"')).toBeGreaterThan(0);
    expect(step.indexOf('"document_index", "reindex", "--if-needed"')).toBeGreaterThan(
      step.indexOf('"migrate", "--check"'),
    );
  });

  // Paperless's own checks come before its migrations: one refuses a skipped version. Before them, an
  // install that stopped before its end is cleared away.
  it.each([
    ["nothing fails", 0, "a password", ["shell", "check", "migrate", "shell"], true],
    ["the database doesn't answer", 1, "a password", ["shell"], false],
    ["the checks fail", 2, "a password", ["shell", "check"], false],
    ["a migration fails", 3, "a password", ["shell", "check", "migrate"], false],
    ["no administrator exists", 4, "a password", ["shell", "check", "migrate", "shell"], false],
    ["the admin password is empty", 0, "", [], false],
  ])("the release command, when %s", (_case, failing, password, steps, passes) => {
    const dir = mkdtempSync(join(tmpdir(), "paperless-release-")).replaceAll("\\", "/");
    try {
      writeFileSync(`${dir}/opscrew-env.sh`, "");
      writeFileSync(
        `${dir}/python3`,
        '#!/bin/sh\necho "$2" >> steps\n[ $(wc -l < steps) != "$FAILING" ]\n',
        {
          mode: 0o755,
        },
      );
      const script = (generation.files["opscrew-release.sh"] ?? "").replace("/usr/local/bin", dir);
      const ran = spawnSync(SH, ["-c", `PATH="$PWD:$PATH"\n${script}`], {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          FAILING: String(failing),
          PAPERLESS_ADMIN_PASSWORD: password,
          PAPERLESS_SRC_DIR: dir,
        },
      });
      const done = existsSync(`${dir}/steps`) ? readFileSync(`${dir}/steps`, "utf8") : "";
      expect(done.split("\n").filter(Boolean)).toEqual(steps);
      expect(ran.status === 0).toBe(passes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // A server passes the command to the image's entrypoint as it is, a Portainer stack inside `sh -c`.
  it.skipIf(process.platform === "win32").each([
    ["a server", ["/bin/echo", "ran"]],
    ["a Portainer stack", ["sh", "-c", 'if [ "$NOPE" = skip ]; then exit 0; fi; /bin/echo ran']],
  ])("runs the release command of %s without s6", (_target, args) => {
    const entrypoint = generation.files["opscrew-entrypoint.sh"] ?? "";
    const ran = spawnSync("sh", ["-c", entrypoint, "entrypoint", ...args], { encoding: "utf8" });
    expect({ status: ran.status, out: ran.stdout }).toEqual({ status: 0, out: "ran\n" });
  });

  it("runs Valkey as a private companion and keeps its queue beside the documents", () => {
    expect(declaredApp(generation.declared).storage).toMatchObject({
      volumes: [
        { name: "storage", dir: "storage" },
        { name: "redis", dir: "redis" },
      ],
    });
    const [broker, ...others] = declaredApp(generation.declared).companions ?? [];
    expect(others).toEqual([]);
    expect(broker).toMatchObject({
      name: "broker",
      volumes: [{ volume: "redis", target: "/usr/src/paperless/redis" }],
    });
    expect(broker?.publicPorts).toBeUndefined();
    // Valkey's own user in its image, never root; the image gives that user its folder.
    expect(broker?.user).toBe("999:1000");
    expect(broker?.command?.join(" ")).toContain("valkey-server --dir /usr/src/paperless/redis ");
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile).toContain("PAPERLESS_REDIS=redis://broker:6379 ");
    // An upload waits there until it is read, so it must outlive a deploy as the queue does.
    expect(dockerfile).toContain("PAPERLESS_SCRATCH_DIR=/usr/src/paperless/storage/scratch ");
    expect(dockerfile).toContain("install -d -o 999 -g 1000 -m 0700 /usr/src/paperless/redis\n");
  });

  it("has no blocker on OpsCrew 0.2.18, and names the broker and its folder on one before 0.2.15", () => {
    expect(generation.blockers).toEqual([]);
    const older = run(undefined, { commit: CATALOG.commit });
    expect(older.blockers.map((blocker) => blocker.code)).toEqual(["G4", "G6", "G11"]);
    expect(coreCheck(older.declared)).toEqual({ ok: true });
  });

  it("fills PAPERLESS_URL from domain, generates both vault secrets, and supports optional SMTP", () => {
    expect(generation.generatedSecrets).toEqual([
      "PAPERLESS_ADMIN_PASSWORD",
      "PAPERLESS_SECRET_KEY",
    ]);
    expect(
      declaredApp(generation.declared)
        .app.env.filter((v) => v.secret)
        .map((v) => v.name),
    ).toEqual([
      "PAPERLESS_SECRET_KEY",
      "PAPERLESS_ADMIN_PASSWORD",
      "PAPERLESS_EMAIL_HOST_USER",
      "PAPERLESS_EMAIL_HOST_PASSWORD",
    ]);
    expect(generation.variables).toEqual({
      PAPERLESS_URL: "https://docs.example.com",
      PAPERLESS_ADMIN_USER: "admin",
      PAPERLESS_ADMIN_MAIL: "admin@example.com",
      PAPERLESS_TIME_ZONE: "UTC",
      PAPERLESS_OCR_LANGUAGE: "eng",
      PAPERLESS_EMAIL_HOST: "smtp.example.com",
      PAPERLESS_EMAIL_PORT: "587",
      SMTP_TLS: "starttls",
      PAPERLESS_EMAIL_FROM: "paperless@example.com",
    });

    const noSmtp = run((inputs) => {
      delete inputs.smtp;
    });
    expect(noSmtp.variables).toEqual({
      PAPERLESS_URL: "https://docs.example.com",
      PAPERLESS_ADMIN_USER: "admin",
      PAPERLESS_ADMIN_MAIL: "admin@example.com",
      PAPERLESS_TIME_ZONE: "UTC",
      PAPERLESS_OCR_LANGUAGE: "eng",
    });
  });

  it("maps STARTTLS, implicit TLS and none explicitly in SMTP_TLS", () => {
    const tls = (mode: string, port: number) =>
      run((inputs) => {
        const smtp = inputs.smtp as Record<string, unknown>;
        smtp.tls = mode;
        smtp.port = port;
      }).variables.SMTP_TLS;
    expect(tls("starttls", 587)).toBe("starttls");
    expect(tls("implicit", 465)).toBe("implicit");
    expect(tls("none", 25)).toBe("none");
  });

  it("opscrew-env.sh bridges PostgreSQL, Valkey REDIS_URL and explicit SMTP TLS flags without echoing secrets", async () => {
    const envScript = generation.files["opscrew-env.sh"] ?? "";
    expect(envScript).not.toMatch(/set\s+-[a-z]*x/);

    const dir = mkdtempSync(join(tmpdir(), "paperless-env-"));
    try {
      const envPath = join(dir, "opscrew-env.sh");
      writeFileSync(envPath, envScript, "utf8");
      const dbPass = `Pg${randomBytes(8).toString("hex")}`;
      const redisPass = `Rd${randomBytes(8).toString("hex")}`;

      const probe = (extraEnv: Record<string, string>) =>
        execFileAsync(
          SH,
          [
            "-c",
            `. "$1" && printf '%s|%s|%s|%s|%s|%s|%s|%s|%s|%s' "$PAPERLESS_DBENGINE" "$PAPERLESS_DBHOST" "$PAPERLESS_DBPORT" "$PAPERLESS_DBNAME" "$PAPERLESS_DBUSER" "$( [ "$PAPERLESS_DBPASS" = "$EXPECT_DB_PASS" ] && printf ok || printf bad )" "$( [ "$PAPERLESS_REDIS" = "$EXPECT_REDIS" ] && printf ok || printf bad )" "$PAPERLESS_EMAIL_USE_TLS" "$PAPERLESS_EMAIL_USE_SSL" "$PAPERLESS_DATA_DIR"`,
            "--",
            envPath,
          ],
          { env: { ...process.env, ...extraEnv }, encoding: "utf8" },
        );

      const redisUrl = `redis://:${redisPass}@valkey.internal:6379/0`;
      const fromUrl = await probe({
        DATABASE_URL: `postgresql://pluser:${dbPass}@pg.internal:5433/paperlessdb?sslmode=disable`,
        REDIS_URL: redisUrl,
        EXPECT_DB_PASS: dbPass,
        EXPECT_REDIS: redisUrl,
        PAPERLESS_EMAIL_HOST: "smtp.example.com",
        SMTP_TLS: "starttls",
      });
      expect(fromUrl.stdout).toBe(
        "postgresql|pg.internal|5433|paperlessdb|pluser|ok|ok|true|false|/usr/src/paperless/storage/data",
      );
      expect(fromUrl.stdout + fromUrl.stderr).not.toContain(dbPass);
      expect(fromUrl.stdout + fromUrl.stderr).not.toContain(redisPass);

      const discreteImplicit = await probe({
        DB_HOST: "postgres",
        DB_PORT: "5432",
        DB_NAME: "paperless",
        DB_USER: "paperless",
        DB_PASSWORD: dbPass,
        REDIS_URL: redisUrl,
        EXPECT_DB_PASS: dbPass,
        EXPECT_REDIS: redisUrl,
        PAPERLESS_EMAIL_HOST: "smtp.example.com",
        SMTP_TLS: "implicit",
      });
      expect(discreteImplicit.stdout).toBe(
        "postgresql|postgres|5432|paperless|paperless|ok|ok|false|true|/usr/src/paperless/storage/data",
      );
      expect(discreteImplicit.stdout + discreteImplicit.stderr).not.toContain(dbPass);
      expect(discreteImplicit.stdout + discreteImplicit.stderr).not.toContain(redisPass);

      const noSmtp = await probe({
        DB_HOST: "postgres",
        DB_PASSWORD: dbPass,
        EXPECT_DB_PASS: dbPass,
        EXPECT_REDIS: "",
      });
      expect(noSmtp.stdout).toBe(
        "postgresql|postgres|5432|paperless|paperless|ok|ok|||/usr/src/paperless/storage/data",
      );

      await expect(
        execFileAsync(SH, ["-c", `. "$1"`, "--", envPath], {
          env: {
            ...process.env,
            PAPERLESS_EMAIL_HOST: "smtp.example.com",
            SMTP_TLS: "bogus",
          },
          encoding: "utf8",
        }),
      ).rejects.toThrow(/unsupported SMTP_TLS mode/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
