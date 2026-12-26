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

const HAPROXY =
  "docker.io/library/haproxy@sha256:c7c13243c8cc6793365e823506234e8d03857faa12eef4bedc1ae0cfc0da81a8";

let entry: CatalogEntry;
let generation: Generation;

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/ollama"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the Ollama template");
  entry = found;
  const generated = generate(entry.template, entry.files, entry.sampleInputs, CATALOG);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  generation = generated.generation;
});

describe("the Ollama template", () => {
  it("validates as an available ai template", () => {
    expect(entry.template.id).toBe("ollama");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("ai");
    expect(entry.template.version).toBe("0.40.21");
    expect(entry.template.upstream.licence).toBe("MIT AND GPL-2.0-or-later");
  });

  it("tells an existing project's owner about the API key and the origins setting", () => {
    const { upgradeNote, settings, secrets } = entry.template;
    expect(secrets?.map(({ env }) => env)).toEqual(["OLLAMA_PROXY_KEY"]);
    expect(upgradeNote).toContain("in the project's secrets as OLLAMA_PROXY_KEY");
    expect(settings?.map(({ key }) => key)).not.toContain("origins");
    expect(upgradeNote).toContain("The origins setting is gone");
  });

  it("generates a rootless Dockerfile pinned to the multi-arch Ollama image at WORKDIR /home/ollama", () => {
    const dockerfile = generation.files.Dockerfile ?? "";
    expect(dockerfile).toContain(`FROM ${IMAGE}`);
    expect(dockerfile).toContain("USER ollama");
    expect(dockerfile).toContain("HOME=/home/ollama");
    expect(dockerfile).toContain("OLLAMA_MODELS=/home/ollama/.ollama/models");
    expect(dockerfile).toContain("OLLAMA_HOST=127.0.0.1:11435");
    expect(dockerfile).toContain("WORKDIR /home/ollama");
    expect(dockerfile).toContain('ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]');
    expect(dockerfile).toContain(`FROM ${HAPROXY} AS haproxy`);
    expect(Object.keys(generation.files).sort()).toEqual([
      "Dockerfile",
      "haproxy.cfg",
      "opscrew-entrypoint.sh",
      "opscrew/declared.yaml",
    ]);
    expect(generation.pins).toEqual({
      app: {
        repository: "docker.io/ollama/ollama",
        tag: "0.40.21",
        digest: IMAGE.split("@")[1],
      },
      haproxy: {
        repository: "docker.io/library/haproxy",
        tag: "3.2.29-trixie",
        digest: HAPROXY.split("@")[1],
      },
    });
  });

  it("asks every call but the health route for the generated key, compared in constant time", () => {
    expect(generation.generatedSecrets).toEqual(["OLLAMA_PROXY_KEY"]);
    const config = generation.files["haproxy.cfg"] ?? "";
    expect(config).toContain("bind :11434\n");
    expect(config).toContain("set-var(txn.key) env(OLLAMA_PROXY_KEY)");
    expect(config).toContain("secure_memcmp(txn.key)");
    expect(config).toContain("acl health path /\n");
    expect(config).toMatch(
      /http-request return status 401 .* unless health reads or has_key right_key\n/,
    );
    // Ollama itself never sees the key.
    expect(config).toContain("http-request del-header Authorization");
    const entrypoint = generation.files["opscrew-entrypoint.sh"] ?? "";
    expect(entrypoint).toContain("env -u OLLAMA_PROXY_KEY /bin/ollama serve &");
    expect(entrypoint).toMatch(/if \[ "\$\{#key\}" -lt 16 \]; then/);
    // Either program's end ends the container.
    expect(entrypoint).toContain("wait -n || true");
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

  it("populates runtime defaults", () => {
    expect(generation.variables).toEqual({
      OLLAMA_KEEP_ALIVE: "5m",
      OLLAMA_MAX_LOADED_MODELS: "1",
      OLLAMA_NUM_PARALLEL: "1",
      OLLAMA_NO_CLOUD: "true",
    });
  });
});
