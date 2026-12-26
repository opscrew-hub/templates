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
const SERVER_IMAGE =
  "ghcr.io/immich-app/immich-server@sha256:fc880c1bf665b4aab1e74c15e56ab871225989cd546536e6b77e771869af06bd";
const ML_IMAGE =
  "ghcr.io/immich-app/immich-machine-learning@sha256:739405742a79bd7447227c553bb62ed5491aa36acf00bc667af7f9c93b6fae91";
const VALKEY_IMAGE =
  "docker.io/valkey/valkey@sha256:1b0f8bddc9e92cfb06880738844dcfab84133c7b6a4825f5379cfcd7b8d53c70";
const DB_IMAGE =
  "ghcr.io/immich-app/postgres@sha256:bcf63357191b76a916ae5eb93464d65c07511da41e3bf7a8416db519b40b1c23";

const COMPANION_IMAGES = ["database", "machine-learning", "valkey"];

let entry: CatalogEntry;
let generation: Generation;

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/immich"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the immich template");
  entry = found;
  const generated = generate(entry.template, entry.files, entry.sampleInputs, CATALOG);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  generation = generated.generation;
});

describe("the immich template", () => {
  it("validates as an available media template with AGPL-3.0-only licence", () => {
    expect(entry.template.id).toBe("immich");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("media");
    expect(entry.template.version).toBe("3.4.2");
    expect(entry.template.upstream.licence).toBe("AGPL-3.0-only");
    expect(entry.template.actions).toEqual(["deploy", "upgrade", "logs", "restore", "destroy"]);
  });

  it("pins all four official Immich stack images by their multi-arch OCI index digests", () => {
    expect(Object.keys(entry.template.images).sort()).toEqual(["app", ...COMPANION_IMAGES].sort());
    expect(generation.pins).toEqual({
      app: {
        repository: "ghcr.io/immich-app/immich-server",
        tag: "v3.4.2",
        digest: SERVER_IMAGE.split("@")[1],
      },
      "machine-learning": {
        repository: "ghcr.io/immich-app/immich-machine-learning",
        tag: "v3.4.2",
        digest: ML_IMAGE.split("@")[1],
      },
      valkey: {
        repository: "docker.io/valkey/valkey",
        tag: "9",
        digest: VALKEY_IMAGE.split("@")[1],
      },
      database: {
        repository: "ghcr.io/immich-app/postgres",
        tag: "14-vectorchord0.4.3-pgvectors0.2.0",
        digest: DB_IMAGE.split("@")[1],
      },
    });
  });

  it("generates a Dockerfile running only immich-server at WORKDIR /", () => {
    const lines = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual([`FROM ${SERVER_IMAGE}`, "WORKDIR /"]);
    expect(Object.keys(generation.files).sort()).toEqual(["Dockerfile", "opscrew/declared.yaml"]);
  });

  it("serves port 2283 with /api/server/ping, 2048 MB upload limit, 6144 MB recommended memory, and vaulted DB_PASSWORD", () => {
    expect(generation.declared.app).toMatchObject({
      port: 2283,
      healthPath: "/api/server/ping",
      maxBodyMb: 2048,
      memoryMb: 6144,
      build: { builder: "own-dockerfile", probe: "none" },
    });
    expect(generation.declared.storage).toEqual({ files: { dir: "data" } });
    expect(generation.declared.services).toEqual([]);
    expect(generation.generatedSecrets).toEqual(["DB_PASSWORD"]);
    expect(generation.declared.app?.env).toEqual([
      { name: "TZ", secret: false },
      { name: "DB_USERNAME", secret: false },
      { name: "DB_DATABASE_NAME", secret: false },
      { name: "DB_PASSWORD", secret: true },
    ]);
    expect(generation.variables).toEqual({
      TZ: "Etc/UTC",
      DB_USERNAME: "postgres",
      DB_DATABASE_NAME: "immich",
    });
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("honestly reports blockers G4 (three volumes) and G6 (three companion images)", () => {
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G4", "G6"]);
    const [g4, g6] = generation.blockers;
    expect(g4).toMatchObject({
      code: "G4",
      folders: ["/data", "/cache", "/var/lib/postgresql/data"],
    });
    expect(g6).toMatchObject({
      code: "G6",
      images: COMPANION_IMAGES,
    });
    expect(g4?.message).toContain("needs 3");
    for (const name of COMPANION_IMAGES) expect(g6?.message).toContain(`\`${name}\``);
  });
});
