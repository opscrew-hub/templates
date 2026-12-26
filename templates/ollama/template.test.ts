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
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };
const IMAGE =
  "docker.io/ollama/ollama@sha256:8079c3b9ed3c128e1eb2f5f59157f5ad895b7050eb8a9fcd4c06f496b282c3fd";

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
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/ollama"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Ollama template");
  entry = found;
  generation = run();
});

describe("the Ollama template", () => {
  it("validates as an available ai template under MIT", () => {
    expect(entry.template.id).toBe("ollama");
    // Offered again once its access is finished (opscrew-hub/templates#67).
    expect(entry.template.stage).toBe("example");
    expect(entry.template.category).toBe("ai");
    expect(entry.template.version).toBe("0.40.21");
    expect(entry.template.upstream.licence).toBe("MIT");
  });

  it("generates a rootless Dockerfile pinned to the multi-arch Ollama image at WORKDIR /home/ollama", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile).toContain(`FROM ${IMAGE}`);
    expect(dockerfile).toContain("USER ollama");
    expect(dockerfile).toContain("HOME=/home/ollama");
    expect(dockerfile).toContain("OLLAMA_MODELS=/home/ollama/.ollama/models");
    expect(dockerfile).toContain("OLLAMA_HOST=0.0.0.0:11434");
    expect(dockerfile).toContain("WORKDIR /home/ollama");
    expect(dockerfile).toContain('ENTRYPOINT ["/bin/ollama"]');
    expect(dockerfile).toContain('CMD ["serve"]');
    expect(Object.keys(generation.files).sort()).toEqual(["Dockerfile", "opscrew/declared.yaml"]);
    expect(generation.pins).toEqual({
      app: {
        repository: "docker.io/ollama/ollama",
        tag: "0.40.21",
        digest: IMAGE.split("@")[1],
      },
    });
  });

  it("serves port 11434 with /, keeps /home/ollama/.ollama, needs no backing services, and reports no blockers", () => {
    expect(declaredApp(generation.declared).app).toMatchObject({
      port: 11434,
      healthPath: "/",
      maxBodyMb: 100,
      memoryMb: 4096,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(declaredApp(generation.declared).storage).toEqual({ files: { dir: ".ollama" } });
    expect(declaredApp(generation.declared).services).toEqual([]);
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("populates runtime defaults and marks OLLAMA_ORIGINS optional when omitted", () => {
    expect(generation.generatedSecrets).toEqual([]);
    expect(generation.variables).toEqual({
      OLLAMA_KEEP_ALIVE: "5m",
      OLLAMA_MAX_LOADED_MODELS: "1",
      OLLAMA_NUM_PARALLEL: "1",
      OLLAMA_NO_CLOUD: "true",
    });
    expect(declaredApp(generation.declared).app.env).toContainEqual({
      name: "OLLAMA_ORIGINS",
      secret: false,
      optional: true,
    });

    const withOrigins = run((inputs) => {
      (inputs.settings as Record<string, unknown>).origins = "https://ai.example.com";
    });
    expect(withOrigins.variables.OLLAMA_ORIGINS).toBe("https://ai.example.com");
  });
});
