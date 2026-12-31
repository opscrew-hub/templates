import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
  "docker.io/n8nio/n8n@sha256:239af82b5092901ccf086942e1312a535faf6e329053ba653dad310eba119d19";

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
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/n8n"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the n8n template");
  entry = found;
  generation = run();
});

describe("the n8n template", () => {
  it("validates as an available automation template with optional SMTP and Sustainable Use License", () => {
    expect(entry.template.id).toBe("n8n");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("automation");
    expect(entry.template.version).toBe("3.4.4");
    expect(entry.template.smtp?.need).toBe("optional");
    expect(entry.template.upstream.licence).toBe("LicenseRef-Sustainable-Use-License");
  });

  it("generates a rootless Dockerfile pinned to the multi-arch n8n image at WORKDIR /home/node", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile).toContain(`FROM ${IMAGE}`);
    expect(dockerfile).toContain("USER node");
    expect(dockerfile).toContain("WORKDIR /home/node");
    expect(dockerfile).toContain("N8N_PROTOCOL=https");
    expect(dockerfile).toContain("N8N_PROXY_HOPS=2");
    expect(dockerfile).toContain("N8N_SECURE_COOKIE=true");
    expect(dockerfile).toContain("N8N_VERSION_NOTIFICATIONS_ENABLED=false");
    expect(dockerfile).toContain("N8N_DIAGNOSTICS_ENABLED=false");
    expect(dockerfile).not.toContain("N8N_DISABLED_MODULES");
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "opscrew-bootstrap.mjs",
      "opscrew-entrypoint.sh",
      "opscrew-env.sh",
      "opscrew-release.sh",
      "opscrew/declared.yaml",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "docker.io/n8nio/n8n",
        tag: "3.4.4",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 5678 with /healthz/readiness, keeps /home/node/.n8n, pairs with PostgreSQL, and reports no blockers", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 5678,
      healthPath: "/healthz/readiness",
      releaseCommand: "/usr/local/bin/opscrew-release.sh",
      maxBodyMb: 50,
      memoryMb: 1024,
      single: true,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).storage).toEqual({
      files: { dir: ".n8n", snapshot: "live" },
    });
    expect(declaredApp(generation.declared).services).toEqual([
      { kind: "postgres", memoryMb: 512 },
    ]);
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared, "0.2.18")).toEqual({ ok: true });
  });

  it("fills domain URLs, generates N8N_ENCRYPTION_KEY, keeps N8N_OWNER_PASSWORD as user vault secret, and supports optional SMTP", () => {
    expect(generation.generatedSecrets).toEqual(["N8N_ENCRYPTION_KEY"]);
    expect(
      declaredApp(generation.declared)
        .app.env.filter((v) => v.secret)
        .map((v) => v.name),
    ).toEqual(["N8N_ENCRYPTION_KEY", "N8N_OWNER_PASSWORD", "N8N_SMTP_USER", "N8N_SMTP_PASS"]);
    expect(generation.variables).toEqual({
      N8N_HOST: "n8n.example.com",
      N8N_EDITOR_BASE_URL: "https://n8n.example.com",
      N8N_WEBHOOK_URL: "https://n8n.example.com",
      GENERIC_TIMEZONE: "UTC",
      N8N_OWNER_EMAIL: "admin@example.com",
      N8N_OWNER_FIRST_NAME: "Admin",
      N8N_OWNER_LAST_NAME: "Owner",
      N8N_SMTP_HOST: "smtp.example.com",
      N8N_SMTP_PORT: "587",
      SMTP_TLS: "starttls",
      N8N_SMTP_SENDER: "n8n@example.com",
    });

    const noSmtp = run((inputs) => {
      delete inputs.smtp;
    });
    expect(noSmtp.variables).toEqual({
      N8N_HOST: "n8n.example.com",
      N8N_EDITOR_BASE_URL: "https://n8n.example.com",
      N8N_WEBHOOK_URL: "https://n8n.example.com",
      GENERIC_TIMEZONE: "UTC",
      N8N_OWNER_EMAIL: "admin@example.com",
      N8N_OWNER_FIRST_NAME: "Admin",
      N8N_OWNER_LAST_NAME: "Owner",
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

  it("opscrew-env.sh bridges PostgreSQL and explicit SMTP TLS flags without echoing secrets", async () => {
    const envScript = generation.files["opscrew-env.sh"] ?? "";
    expect(envScript).not.toMatch(/set\s+-[a-z]*x/);

    const shBin =
      process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
        ? "C:\\Program Files\\Git\\bin\\sh.exe"
        : "sh";

    const dir = mkdtempSync(join(tmpdir(), "n8n-env-"));
    try {
      const envPath = join(dir, "opscrew-env.sh");
      writeFileSync(envPath, envScript, "utf8");
      const dbPass = `Pg${randomBytes(8).toString("hex")}`;

      const probe = (extraEnv: Record<string, string>) =>
        execFileAsync(
          shBin,
          [
            "-c",
            `. "$1" && printf '%s|%s|%s|%s|%s|%s|%s|%s|%s' "$DB_TYPE" "$DB_POSTGRESDB_HOST" "$DB_POSTGRESDB_PORT" "$DB_POSTGRESDB_DATABASE" "$DB_POSTGRESDB_USER" "$WEBHOOK_URL" "$N8N_EMAIL_MODE" "$N8N_SMTP_SSL" "$N8N_SMTP_STARTTLS"`,
            "--",
            envPath,
          ],
          { env: { ...process.env, ...extraEnv }, encoding: "utf8" },
        );

      const starttls = await probe({
        DATABASE_URL: `postgresql://n8nuser:${dbPass}@pg.internal:5433/n8ndb?sslmode=disable`,
        N8N_WEBHOOK_URL: "https://n8n.example.com",
        N8N_SMTP_HOST: "smtp.example.com",
        SMTP_TLS: "starttls",
      });
      expect(starttls.stdout).toBe(
        "postgresdb|pg.internal|5433|n8ndb|n8nuser|https://n8n.example.com|smtp|false|true",
      );
      expect(starttls.stdout + starttls.stderr).not.toContain(dbPass);

      const implicit = await probe({
        DB_HOST: "postgres",
        DB_PORT: "5432",
        DB_NAME: "n8n",
        DB_USER: "n8n",
        DB_PASSWORD: dbPass,
        N8N_WEBHOOK_URL: "https://n8n.example.com",
        N8N_SMTP_HOST: "smtp.example.com",
        SMTP_TLS: "implicit",
      });
      expect(implicit.stdout).toBe(
        "postgresdb|postgres|5432|n8n|n8n|https://n8n.example.com|smtp|true|false",
      );
      expect(implicit.stdout + implicit.stderr).not.toContain(dbPass);

      const noSmtp = await probe({
        DB_HOST: "postgres",
        N8N_WEBHOOK_URL: "https://n8n.example.com",
      });
      expect(noSmtp.stdout).toBe("postgresdb|postgres|5432|n8n|n8n|https://n8n.example.com|||");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  describe("opscrew-bootstrap.mjs", () => {
    const password = `Pass"%${randomBytes(8).toString("hex")}9`;
    let dir: string;
    let server: Server;
    let posted: unknown[];

    // Stands in for the image: an `n8n` that notes how it is started, its `pg`, and its web server.
    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), "n8n-bootstrap-"));
      posted = [];
      mkdirSync(join(dir, "node_modules/pg"), { recursive: true });
      const files: Record<string, string> = {
        "bootstrap.mjs": generation.files["opscrew-bootstrap.mjs"] ?? "",
        "package.json": "{}",
        "n8n.cjs": `const args = process.argv.slice(2).join(" ");
          require("node:fs").appendFileSync(process.env.LOG, "n8n " + args + "\\n");
          if (args !== "") {
            const secret = process.env.DB_POSTGRESDB_PASSWORD;
            if (process.env.BROKEN)
              console.log("migration X failed", secret, encodeURIComponent(secret), JSON.stringify(secret));
            process.exit(process.env.BROKEN ? 1 : 0);
          }
          setInterval(() => {}, 1000);`,
        "node_modules/pg/index.js": `const fs = require("node:fs");
          exports.Client = class {
            async connect() {}
            async end() {}
            async query(sql) {
              const grant =
                sql.includes("GRANT TEMPORARY ON DATABASE") &&
                sql.includes("GRANT CREATE ON SCHEMA public");
              fs.appendFileSync(process.env.LOG, grant ? "grant\\n" : "owner?\\n");
              return { rows: [{ claimed: fs.existsSync(process.env.LOG + ".owner") }] };
            }
          };`,
      };
      for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
      server = createServer(async (req, res) => {
        if (req.url === "/rest/owner/setup") {
          posted.push(JSON.parse(await text(req)));
          writeFileSync(join(dir, "log.owner"), "");
        }
        // Ready only once the full n8n has started.
        res.statusCode = readFileSync(join(dir, "log"), "utf8").includes("n8n \n") ? 200 : 503;
        res.end("{}");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    });

    afterEach(async () => {
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    });

    /** Runs the release step; what it printed, its exit code, and each start of n8n and query. */
    async function release(env: Record<string, string> = {}) {
      writeFileSync(join(dir, "log"), "");
      const run = await execFileAsync(process.execPath, [join(dir, "bootstrap.mjs")], {
        env: {
          ...process.env,
          LOG: join(dir, "log"),
          N8N_BIN: process.execPath,
          N8N_BOOTSTRAP_ARG: join(dir, "n8n.cjs"),
          N8N_BOOTSTRAP_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          N8N_PACKAGE_DIR: dir,
          DB_POSTGRESDB_PASSWORD: password,
          ...env,
        },
        encoding: "utf8",
      }).then(
        ({ stdout, stderr }) => ({ code: 0, printed: stdout + stderr }),
        (error) => ({ code: error.code, printed: error.stdout + error.stderr }),
      );
      expect(run.printed).not.toContain(password);
      return { ...run, steps: readFileSync(join(dir, "log"), "utf8").trim().split("\n") };
    }

    const OWNER = { N8N_OWNER_EMAIL: "admin@example.com", N8N_OWNER_PASSWORD: password };
    const MIGRATES = "n8n list:workflow --onlyId";

    it("starts n8n itself only to claim the owner, and never again", async () => {
      const first = await release(OWNER);
      expect(first).toMatchObject({ code: 0, steps: [MIGRATES, "grant", "owner?", "n8n"] });
      expect(first.printed).not.toContain("admin@example.com");
      expect(posted).toEqual([
        { email: "admin@example.com", firstName: "Admin", lastName: "Owner", password },
      ]);

      // Not even the owner's details are needed any more.
      expect(await release()).toMatchObject({ code: 0, steps: [MIGRATES, "grant", "owner?"] });
      expect(posted).toHaveLength(1);
    }, 30_000);

    it("cuts the owner's names to the 32 characters n8n takes", async () => {
      const names = {
        N8N_OWNER_FIRST_NAME: "é".repeat(40),
        N8N_OWNER_LAST_NAME: ` ${"b".repeat(32)} `,
      };
      expect(await release({ ...OWNER, ...names })).toMatchObject({ code: 0 });
      expect(posted).toEqual([
        {
          email: "admin@example.com",
          firstName: "é".repeat(32),
          lastName: "b".repeat(32),
          password,
        },
      ]);
    }, 30_000);

    it("stops with n8n's own reason, without its secrets, when the migration fails", async () => {
      const failed = await release({ ...OWNER, BROKEN: "1" });
      expect(failed).toMatchObject({ code: 1, steps: [MIGRATES] });
      expect(failed.printed).toContain('migration X failed *** *** "***"');
    }, 30_000);

    it("asks for the owner's details on the first deploy", async () => {
      const failed = await release();
      expect(failed.code).toBe(1);
      expect(failed.printed).toContain("N8N_OWNER_EMAIL must be set");
    }, 30_000);
  });
});
