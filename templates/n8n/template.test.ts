import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type CatalogEntry,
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
  const generated = generate(entry.template, entry.files, inputs, CATALOG);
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
    expect(dockerfile).toContain("N8N_PROXY_HOPS=1");
    expect(dockerfile).toContain("N8N_SECURE_COOKIE=true");
    expect(dockerfile).toContain("N8N_VERSION_NOTIFICATIONS_ENABLED=false");
    expect(dockerfile).toContain("N8N_DIAGNOSTICS_ENABLED=false");
    expect(dockerfile).toContain("N8N_DISABLED_MODULES=data-table");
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
    expect(generation.declared.app).toMatchObject({
      port: 5678,
      healthPath: "/healthz/readiness",
      releaseCommand: "/usr/local/bin/opscrew-release.sh",
      maxBodyMb: 50,
      memoryMb: 1024,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(generation.declared.storage).toEqual({ files: { dir: ".n8n" } });
    expect(generation.declared.services).toEqual([{ kind: "postgres", memoryMb: 512 }]);
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("fills domain URLs, generates N8N_ENCRYPTION_KEY, keeps N8N_OWNER_PASSWORD as user vault secret, and supports optional SMTP", () => {
    expect(generation.generatedSecrets).toEqual(["N8N_ENCRYPTION_KEY"]);
    expect(generation.declared.app.env.filter((v) => v.secret).map((v) => v.name)).toEqual([
      "N8N_ENCRYPTION_KEY",
      "N8N_OWNER_PASSWORD",
      "N8N_SMTP_USER",
      "N8N_SMTP_PASS",
    ]);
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

  it("opscrew-bootstrap.mjs claims initial owner once on localhost and never prints the owner password", async () => {
    const bootstrapScript = generation.files["opscrew-bootstrap.mjs"] ?? "";
    const dir = mkdtempSync(join(tmpdir(), "n8n-bootstrap-"));
    const calls: string[] = [];
    let showSetupOnFirstLoad = true;
    let postedOwner: Record<string, unknown> | undefined;

    const server = createServer((req, res) => {
      const url = req.url ?? "";
      calls.push(`${req.method ?? "GET"} ${url}`);
      if (req.method === "GET" && url === "/healthz/readiness") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (req.method === "GET" && url === "/rest/settings") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: { userManagement: { showSetupOnFirstLoad } } }));
        return;
      }
      if (req.method === "POST" && url === "/rest/owner/setup") {
        let body = "";
        req.on("data", (chunk) => {
          body += String(chunk);
        });
        req.on("end", () => {
          postedOwner = JSON.parse(body) as Record<string, unknown>;
          showSetupOnFirstLoad = false;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ data: { id: "owner-1" } }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    try {
      const bootstrapPath = join(dir, "opscrew-bootstrap.mjs");
      writeFileSync(bootstrapPath, bootstrapScript, "utf8");
      const fakeN8nPath = join(dir, "fake-n8n.mjs");
      writeFileSync(
        fakeN8nPath,
        "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000);\n",
        "utf8",
      );

      const ownerSecret = `Pass${randomBytes(8).toString("hex")}9`;
      const runEnv = {
        ...process.env,
        N8N_BIN: process.execPath,
        N8N_BOOTSTRAP_ARG: fakeN8nPath,
        N8N_BOOTSTRAP_URL: `http://127.0.0.1:${port}`,
        N8N_BOOTSTRAP_WAIT_SECONDS: "10",
        N8N_OWNER_EMAIL: "admin@example.com",
        N8N_OWNER_FIRST_NAME: "Admin",
        N8N_OWNER_LAST_NAME: "Owner",
        N8N_OWNER_PASSWORD: ownerSecret,
      };

      const first = await execFileAsync(process.execPath, [bootstrapPath], {
        env: runEnv,
        encoding: "utf8",
      });
      expect(first.stdout).toContain("Completed initial n8n owner setup for admin@example.com");
      expect(first.stdout + first.stderr).not.toContain(ownerSecret);
      expect(postedOwner).toEqual({
        email: "admin@example.com",
        firstName: "Admin",
        lastName: "Owner",
        password: ownerSecret,
      });
      expect(calls).toEqual([
        "GET /healthz/readiness",
        "GET /rest/settings",
        "POST /rest/owner/setup",
      ]);

      const second = await execFileAsync(process.execPath, [bootstrapPath], {
        env: runEnv,
        encoding: "utf8",
      });
      expect(second.stdout).toContain("n8n instance owner already configured");
      expect(second.stdout + second.stderr).not.toContain(ownerSecret);
      expect(calls).toEqual([
        "GET /healthz/readiness",
        "GET /rest/settings",
        "POST /rest/owner/setup",
        "GET /healthz/readiness",
        "GET /rest/settings",
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
