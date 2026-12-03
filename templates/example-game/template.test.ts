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
  "docker.io/factoriotools/factorio@sha256:edf9f40a4b5fbd549a577448ad4fc9f44a0b0c01087bfd090a327ab9e8b08384";

let entry: CatalogEntry;
let generation: Generation;

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/example-game"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the game server example");
  entry = found;
  const generated = generate(entry.template, entry.files, entry.sampleInputs, CATALOG);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  generation = generated.generation;
});

describe("the game server example (Factorio)", () => {
  it("validates as a validation-only example, never offered", () => {
    expect(entry.template.id).toBe("example-game");
    expect(entry.template.stage).toBe("example");
    expect(entry.template.category).toBe("game");
    expect(entry.template.web).toBeUndefined();
  });

  it("carries a GameSrv block and one GameSrv action", () => {
    expect(entry.template.extensions?.gamesrv).toMatchObject({
      gameId: "factorio",
      engine: "docker-native",
    });
    expect(entry.template.actions.filter((action) => action.includes("."))).toEqual([
      "gamesrv.restart",
    ]);
  });

  it("generates a Dockerfile that runs the pinned index digest and keeps /factorio", () => {
    const from = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(from[0]).toBe(`FROM ${IMAGE}`);
    expect(generation.declared.storage).toEqual({ files: { dir: "factorio" } });
    expect(generation.variables).toEqual({
      SAVE_NAME: "world",
      GENERATE_NEW_SAVE: "true",
      DLC_SPACE_AGE: "false",
    });
  });

  it("passes the core check", () => {
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("reports G3 for the game's UDP port, and G7 (no web process)", () => {
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G1", "G3", "G7"]);
    expect(generation.blockers[1]?.message).toContain("34197/udp");
    expect(generation.requirements.ports).toEqual([
      { port: 34197, protocol: "udp", purpose: "Game traffic from players." },
    ]);
  });
});
