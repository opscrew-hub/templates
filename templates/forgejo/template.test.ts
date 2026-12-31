import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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
  "codeberg.org/forgejo/forgejo@sha256:39362ab93a94c0c9b8b330d2a877ddbb3f02fa8c0cba1b8d686d437b39f36a04";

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
      FORGEJO__server__DOMAIN: "git.example.com",
      FORGEJO__server__ROOT_URL: "https://git.example.com",
      FORGEJO__service__DISABLE_REGISTRATION: "true",
      FORGEJO_ADMIN_USERNAME: "forgejo-admin",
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

  it("releaseCommand creates the initial admin once, keeps the password and token out of argv, and never prints secrets", async () => {
    const releaseScript = generation.files["opscrew-release.sh"] ?? "";
    const envScript = generation.files["opscrew-env.sh"] ?? "";
    const releaseCode = releaseScript
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    expect(releaseCode).not.toMatch(/set\s+-[a-z]*x/);
    expect(releaseCode).not.toMatch(/--password\b|(?<!mkdir)\s-p\b/);
    expect(envScript).not.toMatch(/set\s+-[a-z]*x/);

    const bootstrapToken = `tok_${randomBytes(16).toString("hex")}`;
    const discardedRandom = `rnd_${randomBytes(12).toString("hex")}`;
    const secretValue = `pw-a\\b\t\n"${randomBytes(12).toString("hex")}`;

    const httpCalls: { method: string; url: string; auth?: string; body?: string }[] = [];
    // The user's own token, and a stopped release's beside this one's.
    const tokens = ["laptop", "opscrew-bootstrap-1700000001", "opscrew-bootstrap-1700000000"];
    let lastLogin = "1970-01-01T00:00:00Z";
    let failPatch = false;
    let failDelete = false;

    const server = createServer((req, res) => {
      const method = req.method ?? "GET";
      const url = req.url ?? "";
      let body = "";
      req.on("data", (chunk) => {
        body += String(chunk);
      });
      req.on("end", () => {
        httpCalls.push({ method, url, auth: req.headers.authorization, body });
        if (method === "GET" && url === "/api/healthz") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"status":"pass"}');
          return;
        }
        if (method === "PATCH" && url === "/api/v1/admin/users/forgejo-admin") {
          if (failPatch) {
            res.writeHead(500);
            res.end("boom");
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"username":"forgejo-admin"}');
          return;
        }
        if (method === "GET" && url === "/api/v1/users/forgejo-admin") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ login: "forgejo-admin", last_login: lastLogin }));
          return;
        }
        if (method === "GET" && url === "/api/v1/admin/users/forgejo-admin/tokens?limit=50") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(tokens.map((name) => ({ id: 1, name }))));
          return;
        }
        if (method === "DELETE" && url.startsWith("/api/v1/admin/users/forgejo-admin/tokens/")) {
          if (failDelete) {
            res.writeHead(500);
            res.end("boom");
            return;
          }
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    const dir = mkdtempSync(join(tmpdir(), "forgejo-release-"));
    try {
      const envPath = join(dir, "opscrew-env.sh");
      const releasePath = join(dir, "opscrew-release.sh");
      const setupPath = join(dir, "docker-setup.sh");
      const envToIniPath = join(dir, "environment-to-ini.sh");
      const forgejoPath = join(dir, "fake-forgejo.sh");
      const curlWrapperPath = join(dir, "fake-curl.sh");
      const statePath = join(dir, "admins.txt");
      const logPath = join(dir, "calls.log");
      const argvLogPath = join(dir, "argv.log");

      writeFileSync(envPath, envScript, "utf8");
      writeFileSync(releasePath, releaseScript, "utf8");
      writeFileSync(
        setupPath,
        '#!/bin/sh\necho setup >> "$CALLS_LOG"\nprintf "[database]\\nUSER = $DB_USER\\n" >> "$GITEA_APP_INI"\n',
        "utf8",
      );
      writeFileSync(
        envToIniPath,
        [
          "#!/bin/sh",
          "set -eu",
          'echo "env-to-ini:$FORGEJO__server__HTTP_ADDR" >> "$CALLS_LOG"',
          'if [ "$FORGEJO__server__HTTP_ADDR" != "127.0.0.1" ]; then exit 3; fi',
        ].join("\n"),
        "utf8",
      );
      // Stub Forgejo CLI: records every argv, makes a bootstrap token,
      // and keeps `web` alive until SIGTERM.
      writeFileSync(
        forgejoPath,
        [
          "#!/bin/sh",
          "set -eu",
          'printf "forgejo %s\\n" "$*" >> "$ARGV_LOG"',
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
          '  printf "1\\tforgejo-admin\\tadmin@example.com\\ttrue\\ttrue\\tfalse\\n" > "$ADMINS_STATE"',
          '  printf "generated random password is \'%s\'\\n" "$FAKE_RANDOM_PW"',
          "  echo \"New user 'forgejo-admin' has been successfully created!\"",
          "  exit 0",
          "fi",
          'if [ "$cmd" = "admin" ] && [ "$2" = "user" ] && [ "$3" = "generate-access-token" ]; then',
          '  echo "token" >> "$CALLS_LOG"',
          '  printf "%s\\n" "$FAKE_BOOTSTRAP_TOKEN"',
          "  exit 0",
          "fi",
          'if [ "$cmd" = "web" ]; then',
          '  echo "web" >> "$CALLS_LOG"',
          "  trap 'exit 0' TERM INT",
          "  while :; do sleep 1; done",
          "fi",
          "exit 2",
        ].join("\n"),
        "utf8",
      );
      // Wrapper around real curl to record every argv passed to curl.
      writeFileSync(
        curlWrapperPath,
        ["#!/bin/sh", "set -eu", 'printf "curl %s\\n" "$*" >> "$ARGV_LOG"', 'exec curl "$@"'].join(
          "\n",
        ),
        "utf8",
      );
      chmodSync(envPath, 0o755);
      chmodSync(releasePath, 0o755);
      chmodSync(setupPath, 0o755);
      chmodSync(envToIniPath, 0o755);
      chmodSync(forgejoPath, 0o755);
      chmodSync(curlWrapperPath, 0o755);

      const runEnv = {
        ...process.env,
        OPSCREW_ENV_SCRIPT: envPath,
        DOCKER_SETUP_BIN: setupPath,
        ENV_TO_INI_BIN: envToIniPath,
        FORGEJO_BIN: forgejoPath,
        CURL_BIN: curlWrapperPath,
        GITEA_APP_INI: join(dir, "app.ini"),
        FORGEJO_BOOTSTRAP_PORT: String(port),
        FORGEJO_BOOTSTRAP_URL: `http://127.0.0.1:${port}`,
        FORGEJO_BOOTSTRAP_WAIT_SECONDS: "10",
        ADMINS_STATE: statePath,
        CALLS_LOG: logPath,
        ARGV_LOG: argvLogPath,
        FAKE_RANDOM_PW: discardedRandom,
        FAKE_BOOTSTRAP_TOKEN: bootstrapToken,
        DB_USER: "the_owner",
        FORGEJO_ADMIN_USERNAME: "forgejo-admin",
        FORGEJO_ADMIN_EMAIL: "admin@example.com",
        FORGEJO_ADMIN_PASSWORD: secretValue,
      };

      const shBin =
        process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
          ? "C:\\Program Files\\Git\\bin\\sh.exe"
          : "sh";

      const first = await execFileAsync(shBin, [releasePath], {
        env: runEnv,
        encoding: "utf8",
      });
      expect(first.stdout).toContain("Created initial Forgejo admin user: forgejo-admin");
      for (const leaked of [secretValue, discardedRandom, bootstrapToken]) {
        expect(first.stdout + first.stderr).not.toContain(leaked);
      }

      // Neither the admin password nor the bootstrap token ever appeared in any process argv.
      const argvLog = readFileSync(argvLogPath, "utf8");
      expect(argvLog).not.toContain(secretValue);
      expect(argvLog).not.toContain(bootstrapToken);
      expect(argvLog).not.toContain(discardedRandom);
      expect(argvLog).not.toMatch(/--password\b/);

      // Password was applied via localhost PATCH JSON body and the temporary token was revoked.
      // The script's character-by-character awk loop was written for and verified against BusyBox
      // awk in codeberg.org/forgejo/forgejo:17 (avoiding gawk-only gsub(/\\/, "\\\\", s)).
      const patchCall = httpCalls.find(
        (call) => call.method === "PATCH" && call.url === "/api/v1/admin/users/forgejo-admin",
      );
      expect(patchCall?.auth).toBe(`token ${bootstrapToken}`);
      expect(JSON.parse(patchCall?.body ?? "{}")).toEqual({
        password: secretValue,
        must_change_password: false,
      });
      const deleteCalls = httpCalls.filter((call) => call.method === "DELETE");
      expect(deleteCalls.map((call) => call.url)).toEqual([
        "/api/v1/admin/users/forgejo-admin/tokens/opscrew-bootstrap-1700000000",
        "/api/v1/admin/users/forgejo-admin/tokens/opscrew-bootstrap-1700000001",
      ]);
      expect(deleteCalls[0]?.auth).toBe(`token ${bootstrapToken}`);

      // The release's settings are never in the app's own app.ini, whether it's there or not.
      const kept = join(dir, "app.ini");
      const appIni = "[server]\nHTTP_PORT = 3000\n";
      expect(existsSync(kept)).toBe(false);
      writeFileSync(kept, appIni, "utf8");

      // Second run is idempotent: skips user creation and temporary web server.
      const second = await execFileAsync(shBin, [releasePath], {
        env: runEnv,
        encoding: "utf8",
      });
      expect(second.stdout).toBe("");
      expect(second.stdout + second.stderr).not.toContain(secretValue);

      const calls = readFileSync(logPath, "utf8").trim().split(/\r?\n/);
      expect(calls).toEqual([
        "setup",
        "migrate",
        "list",
        "create",
        "token",
        "env-to-ini:127.0.0.1",
        "web",
        "setup",
        "migrate",
        "list",
      ]);

      // A release that stops before the password is set: the next one sets it, for the same account.
      const mark = join(dir, "opscrew-first-admin");
      rmSync(statePath, { force: true });
      failPatch = true;
      await expect(
        execFileAsync(shBin, [releasePath], { env: runEnv, encoding: "utf8" }),
      ).rejects.toThrow();
      expect(existsSync(statePath)).toBe(true);
      expect(existsSync(mark)).toBe(true);
      failPatch = false;
      const third = await execFileAsync(shBin, [releasePath], { env: runEnv, encoding: "utf8" });
      expect(third.stdout).toContain("Created initial Forgejo admin user: forgejo-admin");
      expect(readFileSync(logPath, "utf8").trim().split(/\r?\n/).slice(-4)).toEqual([
        "list",
        "token",
        "env-to-ini:127.0.0.1",
        "web",
      ]);
      expect(existsSync(mark)).toBe(false);
      rmSync(statePath, { force: true });

      // A token that couldn't be revoked: the release fails, and the next one revokes it.
      const fails = async () => {
        const error = await execFileAsync(shBin, [releasePath], {
          env: runEnv,
          encoding: "utf8",
        }).then(
          () => undefined,
          (err: { stderr?: string }) => err,
        );
        expect(error).toBeDefined();
        expect(existsSync(mark)).toBe(true);
        return error?.stderr ?? "";
      };
      failDelete = true;
      expect(await fails()).toMatch(/could not be revoked.*Deploy again/);
      expect(existsSync(statePath)).toBe(true);
      failDelete = false;
      await execFileAsync(shBin, [releasePath], { env: runEnv, encoding: "utf8" });
      expect(existsSync(mark)).toBe(false);

      // A site imported over a stopped install: its administrators keep their passwords.
      const patches = () => httpCalls.filter((call) => call.method === "PATCH").length;
      writeFileSync(mark, "", "utf8");
      lastLogin = "2026-12-01T10:00:00Z";
      httpCalls.length = 0;
      expect(await fails()).toContain("beside a stopped install");
      expect(httpCalls.filter((call) => call.method === "DELETE")).toHaveLength(2);
      lastLogin = "1970-01-01T00:00:00Z";
      writeFileSync(statePath, "1\towner\towner@example.com\ttrue\ttrue\tfalse\n", "utf8");
      expect(await fails()).toContain("beside a stopped install");
      expect(await fails()).toContain("change it back instead");
      expect(readFileSync(logPath, "utf8").trim().split(/\r?\n/).at(-1)).toBe("list");
      expect(patches()).toBe(0);

      expect(readFileSync(kept, "utf8")).toBe(appIni);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it.skipIf(process.env.OPSCREW_DOCKER_TESTS !== "1")(
    "opscrew-release.sh awk JSON escaping round-trips tricky passwords inside Forgejo's BusyBox awk",
    async () => {
      const releaseScript = generation.files["opscrew-release.sh"] ?? "";
      const awkMatch = /awk '([\s\S]+?)' >"\$\{workdir\}\/payload\.json"/.exec(releaseScript);
      expect(awkMatch).not.toBeNull();
      const awkProgram = awkMatch?.[1] ?? "";
      const cases = [
        `plain-${randomBytes(8).toString("hex")}`,
        "a\\b",
        "a\\\\b",
        `quotes-"\\'-${randomBytes(6).toString("hex")}`,
        `tabs\tand\nnewlines\rand\b\fcontrols${String.fromCharCode(1)}`,
      ];
      for (const secret of cases) {
        const { stdout } = await execFileAsync(
          "docker",
          ["run", "--rm", "--entrypoint", "awk", "-e", "FORGEJO_ADMIN_PASSWORD", IMAGE, awkProgram],
          {
            env: { ...process.env, FORGEJO_ADMIN_PASSWORD: secret },
            encoding: "utf8",
          },
        );
        expect(JSON.parse(stdout)).toEqual({
          password: secret,
          must_change_password: false,
        });
      }
    },
    60_000,
  );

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
      FORGEJO_ADMIN_USERNAME: "forgejo-admin",
      FORGEJO_ADMIN_EMAIL: "admin@example.com",
    });
    expect(declaredApp(generation.declared).security).toEqual({ probeRule: "root" });
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared, "0.2.18")).toEqual({ ok: true });
  });
});
