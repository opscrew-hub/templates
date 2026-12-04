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
  "ghcr.io/open-webui/open-webui@sha256:f5c36d2d6c39fa6dac100ef6907d741b9571ab3d7be2368a06fa6fc13c35e25f";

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
    expect(entry.template.version).toBe("0.13.5");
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
    expect(dockerfile).toContain('CMD ["bash", "start.sh"]');
    expect(Object.keys(generation.files).sort()).toEqual(["Dockerfile", "opscrew/declared.yaml"]);
    expect(generation.pins).toEqual({
      app: {
        repository: "ghcr.io/open-webui/open-webui",
        tag: "v0.13.5-slim",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 8080 with /health/db, keeps /app/backend/data, pairs with PostgreSQL, and reports only G1", () => {
    expect(generation.declared.app).toMatchObject({
      port: 8080,
      healthPath: "/health/db",
      maxBodyMb: 50,
      memoryMb: 1024,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(generation.declared.storage).toEqual({ files: { dir: "data" } });
    expect(generation.declared.services).toEqual([{ kind: "postgres", memoryMb: 512 }]);
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G1"]);
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("generates vaulted session key and admin password, fills WEBUI_URL, and disables public signup by default", () => {
    expect(generation.generatedSecrets).toEqual(["WEBUI_ADMIN_PASSWORD", "WEBUI_SECRET_KEY"]);
    expect(generation.variables).toEqual({
      WEBUI_URL: "https://ai.example.com",
      WEBUI_ADMIN_EMAIL: "admin@example.com",
      WEBUI_ADMIN_NAME: "Admin",
      ENABLE_SIGNUP: "false",
    });
  });
});
