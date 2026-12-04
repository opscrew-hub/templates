import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  "codeberg.org/forgejo/forgejo@sha256:39362ab93a94c0c9b8b330d2a877ddbb3f02fa8c0cba1b8d686d437b39f36a04";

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
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/forgejo"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Forgejo template");
  entry = found;
  generation = run();
});

describe("the Forgejo template", () => {
  it("validates as an available git template with optional SMTP", () => {
    expect(entry.template.id).toBe("forgejo");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("git");
    expect(entry.template.smtp?.need).toBe("optional");
    expect(entry.template.upstream.licence).toBe("GPL-3.0-or-later");
  });

  it("generates a rootless Dockerfile pinned to the multi-arch Forgejo image at WORKDIR /var/lib", () => {
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([
      `FROM ${IMAGE}`,
      "USER root",
      "COPY --chown=root:root --chmod=0755 opscrew-env.sh opscrew-entrypoint.sh opscrew-release.sh /usr/local/bin/",
      "USER 1000:1000",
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
        repository: "codeberg.org/forgejo/forgejo",
        tag: "17.0.2-rootless",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 3000 with /api/healthz, persists /var/lib/gitea, sets releaseCommand, and pairs with PostgreSQL", () => {
    expect(generation.declared.app).toMatchObject({
      port: 3000,
      healthPath: "/api/healthz",
      maxBodyMb: 100,
      memoryMb: 512,
      releaseCommand: "/usr/local/bin/opscrew-release.sh",
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(generation.declared.storage).toEqual({ files: { dir: "gitea" } });
    expect(generation.declared.services).toEqual([{ kind: "postgres", memoryMb: 512 }]);
  });

  it("locks the installer, disables public registration, generates admin password and bridges PostgreSQL and SMTP", () => {
    expect(generation.variables).toEqual({
      FORGEJO__server__DOMAIN: "git.example.com",
      FORGEJO__server__ROOT_URL: "https://git.example.com",
      FORGEJO__service__DISABLE_REGISTRATION: "true",
      FORGEJO_ADMIN_USERNAME: "admin",
      FORGEJO_ADMIN_EMAIL: "admin@example.com",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "587",
      SMTP_PROTOCOL: "smtp+starttls",
      SMTP_FROM: "forgejo@example.com",
    });
    expect(generation.generatedSecrets).toEqual(["FORGEJO_ADMIN_PASSWORD", "FORGEJO_SECRET_KEY"]);
    const envScript = generation.files["opscrew-env.sh"] ?? "";
    expect(envScript).toContain("export FORGEJO__security__INSTALL_LOCK=true");
    expect(envScript).toContain("export FORGEJO__server__DISABLE_SSH=true");
    expect(envScript).toContain("export FORGEJO__database__DB_TYPE=postgres");
    expect(envScript).toContain("export FORGEJO__mailer__ENABLED=true");
  });

  it("releaseCommand creates the initial admin once and never prints the admin password", () => {
    const releaseScript = generation.files["opscrew-release.sh"] ?? "";
    const envScript = generation.files["opscrew-env.sh"] ?? "";
    expect(releaseScript).not.toMatch(/set\s+-[a-z]*x|--random-password/);
    expect(envScript).not.toMatch(/set\s+-[a-z]*x/);

    const dir = mkdtempSync(join(tmpdir(), "forgejo-release-"));
    try {
      const envPath = join(dir, "opscrew-env.sh");
      const releasePath = join(dir, "opscrew-release.sh");
      const setupPath = join(dir, "docker-setup.sh");
      const forgejoPath = join(dir, "fake-forgejo.sh");
      const statePath = join(dir, "admins.txt");
      const logPath = join(dir, "calls.log");

      writeFileSync(envPath, envScript, "utf8");
      writeFileSync(releasePath, releaseScript, "utf8");
      writeFileSync(setupPath, '#!/bin/sh\necho setup >> "$CALLS_LOG"\n', "utf8");
      // Stub Forgejo CLI: records calls without printing any password, writes admin row on create.
      writeFileSync(
        forgejoPath,
        [
          "#!/bin/sh",
          "set -eu",
          "shift 2 # -c <ini>",
          'cmd="$1"',
          'if [ "$cmd" = "migrate" ]; then',
          '  echo "migrate" >> "$CALLS_LOG"',
          "  exit 0",
          "fi",
          'if [ "$cmd" = "admin" ] && [ "$2" = "user" ] && [ "$3" = "list" ]; then',
          '  echo "list" >> "$CALLS_LOG"',
          '  printf "ID\\tUsername\\tEmail\\tIsActive\\tIsAdmin\\t2FA\\n"',
          '  if [ -f "$ADMINS_STATE" ]; then cat "$ADMINS_STATE"; fi',
          "  exit 0",
          "fi",
          'if [ "$cmd" = "admin" ] && [ "$2" = "user" ] && [ "$3" = "create" ]; then',
          '  echo "create" >> "$CALLS_LOG"',
          '  printf "1\\tadmin\\tadmin@example.com\\ttrue\\ttrue\\tfalse\\n" > "$ADMINS_STATE"',
          "  echo \"New user 'admin' has been successfully created!\"",
          "  exit 0",
          "fi",
          "exit 2",
        ].join("\n"),
        "utf8",
      );
      chmodSync(envPath, 0o755);
      chmodSync(releasePath, 0o755);
      chmodSync(setupPath, 0o755);
      chmodSync(forgejoPath, 0o755);

      const secretValue = `pw-${randomBytes(16).toString("hex")}`;
      const runEnv = {
        ...process.env,
        OPSCREW_ENV_SCRIPT: envPath,
        DOCKER_SETUP_BIN: setupPath,
        FORGEJO_BIN: forgejoPath,
        GITEA_APP_INI: join(dir, "app.ini"),
        ADMINS_STATE: statePath,
        CALLS_LOG: logPath,
        FORGEJO_ADMIN_USERNAME: "admin",
        FORGEJO_ADMIN_EMAIL: "admin@example.com",
        FORGEJO_ADMIN_PASSWORD: secretValue,
      };

      const shBin =
        process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
          ? "C:\\Program Files\\Git\\bin\\sh.exe"
          : "sh";

      const firstOut = execFileSync(shBin, [releasePath], {
        env: runEnv,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      expect(firstOut).toContain("Created initial Forgejo admin user: admin");
      expect(firstOut).not.toContain(secretValue);

      const secondOut = execFileSync(shBin, [releasePath], {
        env: runEnv,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      expect(secondOut).toBe("");
      expect(secondOut).not.toContain(secretValue);

      const calls = readFileSync(logPath, "utf8").trim().split(/\r?\n/);
      expect(calls).toEqual(["setup", "migrate", "list", "create", "setup", "migrate", "list"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it("maps STARTTLS, implicit TLS and none to Forgejo's mailer PROTOCOL values", () => {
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
      FORGEJO__server__DOMAIN: "git.example.com",
      FORGEJO__server__ROOT_URL: "https://git.example.com",
      FORGEJO__service__DISABLE_REGISTRATION: "true",
      FORGEJO_ADMIN_USERNAME: "admin",
      FORGEJO_ADMIN_EMAIL: "admin@example.com",
    });
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G1"]);
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });
});
