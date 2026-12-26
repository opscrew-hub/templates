import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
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
  "ghcr.io/open-webui/open-webui@sha256:89dc128359c27d7380dc6096b03a53d3a5e9740289e859086b25acd1a3762b47";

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
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/open-webui"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Open WebUI template");
  entry = found;
  generation = run();
});

describe("the Open WebUI template", () => {
  it("validates as an available ai template with LicenseRef-Open-WebUI", () => {
    expect(entry.template.id).toBe("open-webui");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("ai");
    expect(entry.template.version).toBe("0.14.3");
    expect(entry.template.upstream.licence).toBe("LicenseRef-Open-WebUI");
  });

  it("generates a rootless Dockerfile pinned to the multi-arch slim image at WORKDIR /app/backend", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile).toContain(`FROM ${IMAGE}`);
    expect(dockerfile).toContain("USER openwebui");
    expect(dockerfile).toContain("WORKDIR /app/backend");
    expect(dockerfile).toContain("WEBUI_AUTH=true");
    expect(dockerfile).toContain("WEBUI_SESSION_COOKIE_SECURE=true");
    expect(dockerfile).toContain("ENABLE_VERSION_UPDATE_CHECK=false");
    expect(dockerfile).toContain("exec bash start.sh");
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "opscrew-admin.py",
      "opscrew-pgvector.py",
      "opscrew-release.sh",
      "opscrew/declared.yaml",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "ghcr.io/open-webui/open-webui",
        tag: "v0.14.3-slim",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 8080 with /health/db, keeps /app/backend/data, pairs with PostgreSQL, and reports no blockers", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 8080,
      healthPath: "/health/db",
      maxBodyMb: 50,
      memoryMb: 1024,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).storage).toEqual({ files: { dir: "data" } });
    expect(declaredApp(generation.declared).services).toEqual([
      { kind: "postgres", memoryMb: 512, options: { extensions: ["vector"] } },
    ]);
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("migrates only in the release command, by full path so it also runs in a Portainer stack", () => {
    expect(declaredApp(generation.declared).app.releaseCommand).toBe(
      "/usr/local/bin/opscrew-release.sh",
    );
    expect(generation.files.Dockerfile).toContain("ENABLE_DB_MIGRATIONS=false");
    expect(generation.files.Dockerfile).toContain("BYPASS_EMBEDDING_AND_RETRIEVAL=true");
    expect(generation.files.Dockerfile).toContain("BYPASS_WEB_SEARCH_EMBEDDING_AND_RETRIEVAL=true");
    expect(generation.files["opscrew-release.sh"]).toContain("export ENABLE_DB_MIGRATIONS=true");
  });

  it("makes the table of document vectors in the release command, never in the running app", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile).toContain("PGVECTOR_CREATE_EXTENSION=false");
    // Changed before the image's code is compiled, or the app would load the old client.
    const change = dockerfile.indexOf("RUN python3 /usr/local/lib/opscrew-pgvector.py && python3");
    expect(change).toBeGreaterThan(0);
    expect(change).toBeLessThan(dockerfile.indexOf("compileall"));
    const release = generation.files["opscrew-release.sh"] ?? "";
    expect(release.indexOf("opscrew-pgvector.py release")).toBeGreaterThan(
      release.indexOf("import open_webui.config"),
    );
    expect(release).toContain("export PYTHONPATH=/app/backend");
  });

  it("makes the administrator in the release command, last, and closes sign-up before that", () => {
    const release = generation.files["opscrew-release.sh"] ?? "";
    expect(release.trim().split("\n").at(-1)).toBe(
      "exec python3 /usr/local/lib/opscrew-admin.py release",
    );
    const admin = generation.files["opscrew-admin.py"] ?? "";
    expect(admin.indexOf('"ui.enable_signup": False')).toBeGreaterThan(0);
    expect(admin.indexOf('"ui.enable_signup": False')).toBeLessThan(
      admin.indexOf("await create_admin_user("),
    );
  });

  it("lets only the address in WEBUI_URL read answers, and closes sign-up", () => {
    expect(generation.files.Dockerfile).toContain("ENABLE_SIGNUP=false");
    const command = /^CMD (.*)$/m.exec(generation.files.Dockerfile ?? "")?.[1] ?? "[]";
    const script = (JSON.parse(command) as string[])[2] ?? "";
    expect(script).toContain("exec bash start.sh");
    for (const address of [
      "https://ai.example.com",
      "https://ai.example.com/",
      "https://ai.example.com/chat/x",
    ]) {
      const shown = spawnSync(
        SH,
        ["-c", script.replace("exec bash start.sh", 'printf %s "$CORS_ALLOW_ORIGIN"')],
        { env: { PATH: process.env.PATH, WEBUI_URL: address }, encoding: "utf8" },
      );
      expect(shown.stdout).toBe("https://ai.example.com");
    }
  });

  it("generates vaulted session key and admin password and fills WEBUI_URL and admin settings", () => {
    expect(generation.generatedSecrets).toEqual(["WEBUI_ADMIN_PASSWORD", "WEBUI_SECRET_KEY"]);
    expect(generation.variables).toEqual({
      WEBUI_URL: "https://ai.example.com",
      WEBUI_ADMIN_EMAIL: "admin@example.com",
      WEBUI_ADMIN_NAME: "Admin",
    });
  });
});
