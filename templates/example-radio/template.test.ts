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
  "ghcr.io/azuracast/azuracast@sha256:ed517bef827c9f074370d48f61d1cbba5bb05f40dd04b46b031ec107443583a2";

let entry: CatalogEntry;
let generation: Generation;

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/example-radio"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the radio example");
  entry = found;
  const generated = generate(entry.template, entry.files, entry.sampleInputs, CATALOG);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  generation = generated.generation;
});

describe("the radio example (AzuraCast)", () => {
  it("validates as a validation-only example, never offered", () => {
    expect(entry.template.id).toBe("example-radio");
    expect(entry.template.stage).toBe("example");
    expect(entry.template.category).toBe("radio");
  });

  it("carries a RadioSrv block and one RadioSrv action", () => {
    expect(entry.template.extensions?.radiosrv).toMatchObject({
      stack: "azuracast",
      mountpoints: [{ path: "/radio.mp3", codec: "mp3", bitrateKbps: 128 }],
    });
    expect(entry.template.actions.filter((action) => action.includes("."))).toEqual([
      "radiosrv.skip-track",
    ]);
  });

  it("serves the web dashboard behind the edge from the pinned index digest", () => {
    const from = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(from[0]).toBe(`FROM ${IMAGE}`);
    expect(generation.declared.app).toMatchObject({
      port: 80,
      healthPath: "/api/status",
      memoryMb: 4096,
    });
    // The core reads the app's folder, which `storage` is relative to, from this WORKDIR.
    expect(generation.files.Dockerfile?.split("\n")).toContain("WORKDIR /var");
    expect(generation.declared.app.env).toContainEqual({
      name: "MYSQL_PASSWORD",
      secret: true,
    });
    expect(generation.generatedSecrets).toEqual(["MYSQL_PASSWORD"]);
  });

  it("passes the core check", () => {
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("reports G3 for the stream, DJ and SFTP ports and G4 for its kept folders", () => {
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual(["G1", "G3", "G4"]);
    expect(generation.requirements.ports?.map((p) => `${p.port}/${p.protocol}`)).toEqual([
      "8000/tcp",
      "8005/tcp",
      "2022/tcp",
    ]);
  });
});
