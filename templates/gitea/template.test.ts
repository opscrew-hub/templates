import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };
const IMAGE =
  "docker.gitea.com/gitea@sha256:a9ed3accc5aa651e795321b36a1f615785e32aee89fb33293412b765b14e6e64";

let entry: CatalogEntry;
let generation: Generation;

function run(change: (inputs: Record<string, unknown>) => void = () => {}): Generation {
  const inputs = structuredClone(entry.sampleInputs) as Record<string, unknown>;
  change(inputs);
  const generated = generate(entry.template, entry.files, inputs, {
    ...CATALOG,
    coreVersion: "0.2.18",
    target: "server",
  });
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  return generated.generation;
}

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/gitea"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Gitea template");
  entry = found;
  generation = run();
});

describe("the Gitea template", () => {
  it("validates as an available git template with optional SMTP", () => {
    expect(entry.template.id).toBe("gitea");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("git");
    expect(entry.template.smtp?.need).toBe("optional");
    expect(entry.template.upstream.licence).toBe("MIT");
  });

  it("generates a rootless Dockerfile pinned to the multi-arch Gitea image at WORKDIR /var/lib", () => {
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      `FROM ${IMAGE}`,
      "USER root",
      "COPY --chown=root:root --chmod=0755 opscrew-env.sh opscrew-entrypoint.sh opscrew-release.sh /usr/local/bin/",
      "USER 1000:1000",
      "ENV GITEA_APP_INI=/var/lib/gitea/custom/conf/app.ini",
      "WORKDIR /var/lib",
      'ENTRYPOINT ["/usr/bin/dumb-init", "--", "/usr/local/bin/opscrew-entrypoint.sh"]',
      "CMD []",
    ]);
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "opscrew-entrypoint.sh",
      "opscrew-env.sh",
      "opscrew-release.sh",
      "opscrew/declared.yaml",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "docker.gitea.com/gitea",
        tag: "29.0.0-rootless",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 3000 with /api/healthz, persists /var/lib/gitea, sets releaseCommand, and pairs with PostgreSQL", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 3000,
      healthPath: "/api/healthz",
      maxBodyMb: 100,
      memoryMb: 512,
      releaseCommand: "/usr/local/bin/opscrew-release.sh",
      single: true,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).storage).toEqual({
      files: { dir: "gitea", snapshot: "stopped" },
    });
    expect(declaredApp(generation.declared).services).toEqual([
      { kind: "postgres", memoryMb: 512 },
    ]);
  });

  it("locks the installer, disables public registration, generates admin password and bridges PostgreSQL and SMTP", () => {
    expect(generation.variables).toEqual({
      GITEA__server__DOMAIN: "git.example.com",
      GITEA__server__ROOT_URL: "https://git.example.com",
      GITEA__service__DISABLE_REGISTRATION: "true",
      GITEA_ADMIN_USERNAME: "gitea-admin",
      GITEA_ADMIN_EMAIL: "admin@example.com",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "587",
      SMTP_PROTOCOL: "smtp+starttls",
      SMTP_FROM: "gitea@example.com",
    });
    expect(generation.generatedSecrets).toEqual(["GITEA_ADMIN_PASSWORD", "GITEA_SECRET_KEY"]);
    const envScript = generation.files["opscrew-env.sh"] ?? "";
    expect(envScript).toContain("export GITEA__security__INSTALL_LOCK=true");
    expect(envScript).toContain("export GITEA__server__DISABLE_SSH=true");
    expect(envScript).toContain("export GITEA__database__DB_TYPE=postgres");
    expect(envScript).toContain("export GITEA__mailer__ENABLED=true");
  });

  it("releaseCommand creates the initial admin once via stdin, keeps the password out of argv, and never prints secrets", async () => {
    const releaseScript = generation.files["opscrew-release.sh"] ?? "";
    const envScript = generation.files["opscrew-env.sh"] ?? "";
    const releaseCode = releaseScript
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    expect(releaseCode).not.toMatch(/set\s+-[a-z]*x/);
    expect(releaseCode).not.toMatch(/--password(?!=|-file)\b|(?<!mkdir)\s-p\b/);
    expect(envScript).not.toMatch(/set\s+-[a-z]*x/);

    const secretValue = `pw-${randomBytes(12).toString("hex")}`;

    const dir = mkdtempSync(join(tmpdir(), "gitea-release-"));
    try {
      const envPath = join(dir, "opscrew-env.sh");
      const releasePath = join(dir, "opscrew-release.sh");
      const setupPath = join(dir, "docker-setup.sh");
      const giteaPath = join(dir, "fake-gitea.sh");
      const statePath = join(dir, "admins.txt");
      const stdinLogPath = join(dir, "stdin.log");
      const logPath = join(dir, "calls.log");
      const argvLogPath = join(dir, "argv.log");

      writeFileSync(envPath, envScript, "utf8");
      writeFileSync(releasePath, releaseScript, "utf8");
      writeFileSync(
        setupPath,
        '#!/bin/sh\necho setup >> "$CALLS_LOG"\nprintf "[database]\\nUSER = $DB_USER\\n" >> "$GITEA_APP_INI"\n',
        "utf8",
      );
      // Stub Gitea CLI: records every argv, reads password from stdin on `--password-file -`.
      writeFileSync(
        giteaPath,
        [
          "#!/bin/sh",
          "set -eu",
          'printf "gitea %s\\n" "$*" >> "$ARGV_LOG"',
          "shift 2 # -c <ini>",
          'cmd="$1"',
          'if [ "$cmd" = "migrate" ]; then',
          '  echo "migrate" >> "$CALLS_LOG"',
          "  exit 0",
          "fi",
          'if [ "$cmd" = "admin" ] && [ "$2" = "user" ] && [ "$3" = "list" ]; then',
          '  echo "list" >> "$CALLS_LOG"',
          '  printf "ID\\tUsername\\tEmail\\tIsActive\\tType\\n"',
          '  if [ "${4:-}" != --admin ] && [ -n "${OTHER_USER:-}" ]; then echo "$OTHER_USER"; fi',
          '  if [ -f "$ADMINS_STATE" ]; then cat "$ADMINS_STATE"; fi',
          "  exit 0",
          "fi",
          'if [ "$cmd" = "admin" ] && [ "$2" = "user" ] && [ "$3" = "create" ]; then',
          '  echo "create" >> "$CALLS_LOG"',
          '  IFS= read -r pw && printf "%s" "$pw" > "$STDIN_LOG"',
          '  printf "1\\tgitea-admin\\tadmin@example.com\\ttrue\\tIndividual\\n" > "$ADMINS_STATE"',
          "  echo \"New user 'gitea-admin' has been successfully created!\"",
          "  exit 0",
          "fi",
          "exit 2",
        ].join("\n"),
        "utf8",
      );
      chmodSync(envPath, 0o755);
      chmodSync(releasePath, 0o755);
      chmodSync(setupPath, 0o755);
      chmodSync(giteaPath, 0o755);

      const runEnv = {
        ...process.env,
        OPSCREW_ENV_SCRIPT: envPath,
        DOCKER_SETUP_BIN: setupPath,
        GITEA_BIN: giteaPath,
        GITEA_APP_INI: join(dir, "app.ini"),
        ADMINS_STATE: statePath,
        STDIN_LOG: stdinLogPath,
        CALLS_LOG: logPath,
        ARGV_LOG: argvLogPath,
        DB_USER: "the_owner",
        GITEA_ADMIN_USERNAME: "gitea-admin",
        GITEA_ADMIN_EMAIL: "admin@example.com",
        GITEA_ADMIN_PASSWORD: secretValue,
      };

      const shBin =
        process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
          ? "C:\\Program Files\\Git\\bin\\sh.exe"
          : "sh";

      const first = await execFileAsync(shBin, [releasePath], {
        env: runEnv,
        encoding: "utf8",
      });
      expect(first.stdout).toContain("Created initial Gitea admin user: gitea-admin");
      expect(first.stdout + first.stderr).not.toContain(secretValue);

      // The admin password arrived via stdin and never appeared in any process argv.
      expect(readFileSync(stdinLogPath, "utf8")).toBe(secretValue);
      const argvLog = readFileSync(argvLogPath, "utf8");
      expect(argvLog).not.toContain(secretValue);
      expect(argvLog).toContain("--password-file -");

      // The release's settings are never written to the app's own app.ini, whether it's there or not.
      const kept = join(dir, "app.ini");
      const appIni = "[server]\nHTTP_PORT = 3000\n";
      expect(existsSync(kept)).toBe(false);
      writeFileSync(kept, appIni, "utf8");

      // Second run is idempotent: skips user creation.
      const second = await execFileAsync(shBin, [releasePath], {
        env: runEnv,
        encoding: "utf8",
      });
      expect(second.stdout).toBe("");
      expect(second.stdout + second.stderr).not.toContain(secretValue);

      const calls = readFileSync(logPath, "utf8").trim().split(/\r?\n/);
      expect(calls).toEqual([
        ...["setup", "migrate", "list", "list", "create"],
        ...["setup", "migrate", "list"],
      ]);

      // Missing password on a fresh database fails clearly.
      rmSync(statePath, { force: true });
      await expect(
        execFileAsync(shBin, [releasePath], {
          env: { ...runEnv, GITEA_ADMIN_PASSWORD: "" },
          encoding: "utf8",
        }),
      ).rejects.toThrow(/GITEA_ADMIN_PASSWORD are required/);

      // No administrator, and another account has the name or the email: the release makes none,
      // says so, and lets the new version go live.
      for (const other of ["7 Gitea-Admin other@example.com", "7 other Admin@Example.com"]) {
        const taken = await execFileAsync(shBin, [releasePath], {
          env: { ...runEnv, OTHER_USER: `${other} true false false Individual` },
          encoding: "utf8",
        });
        expect(taken.stderr).toContain("No administrator was made");
        expect(taken.stdout + taken.stderr).not.toContain(secretValue);
        expect(existsSync(statePath)).toBe(false);
      }

      expect(readFileSync(kept, "utf8")).toBe(appIni);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("maps STARTTLS, implicit TLS and none to Gitea's mailer PROTOCOL values", () => {
    const protocol = (tls: string, port: number) =>
      run((inputs) => {
        const smtp = inputs.smtp as Record<string, unknown>;
        smtp.tls = tls;
        smtp.port = port;
      }).variables.SMTP_PROTOCOL;
    expect(protocol("starttls", 587)).toBe("smtp+starttls");
    expect(protocol("implicit", 465)).toBe("smtps");
    expect(protocol("none", 25)).toBe("smtp");
  });

  it("generates without SMTP when omitted and matches the core declared schema", () => {
    const noSmtp = run((inputs) => {
      delete inputs.smtp;
    });
    expect(noSmtp.variables).toEqual({
      GITEA__server__DOMAIN: "git.example.com",
      GITEA__server__ROOT_URL: "https://git.example.com",
      GITEA__service__DISABLE_REGISTRATION: "true",
      GITEA_ADMIN_USERNAME: "gitea-admin",
      GITEA_ADMIN_EMAIL: "admin@example.com",
    });
    expect(declaredApp(generation.declared).security).toEqual({ probeRule: "root" });
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared, "0.2.18")).toEqual({ ok: true });
  });
});
