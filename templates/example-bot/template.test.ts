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
  "docker.io/library/eggdrop@sha256:36b28efa056a7b8377e1af9a8306b1dc2072f8bf66dcc6f512582ded6d8e59e5";

let entry: CatalogEntry;
let generation: Generation;

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/example-bot"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the bot example");
  entry = found;
  const generated = generate(entry.template, entry.files, entry.sampleInputs, CATALOG);
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  generation = generated.generation;
});

describe("the bot example (Eggdrop)", () => {
  it("validates as a validation-only example, never offered", () => {
    expect(entry.template.id).toBe("example-bot");
    expect(entry.template.stage).toBe("example");
    expect(entry.template.category).toBe("bot");
    expect(entry.template.web).toBeUndefined();
  });

  it("carries a BotSrv block and one BotSrv action", () => {
    expect(entry.template.extensions?.botsrv).toMatchObject({
      platform: "irc",
      archetype: "stateful-session",
      singleInstance: true,
    });
    expect(entry.template.actions.filter((action) => action.includes("."))).toEqual([
      "botsrv.restart",
    ]);
  });

  it("generates a Dockerfile that runs the pinned index digest and keeps the data folder", () => {
    const from = (generation.files.Dockerfile ?? "")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(from[0]).toBe(`FROM ${IMAGE}`);
    expect(declaredApp(generation.declared).storage).toEqual({ files: { dir: "data" } });
    expect(generation.variables).toEqual({ NICK: "examplebot", SERVER: "irc.example.net" });
    expect(declaredApp(generation.declared).app.env).toContainEqual({
      name: "EGGOWNER_PASS",
      secret: true,
    });
  });

  it("passes the core check", () => {
    expect(coreCheck(generation.declared)).toEqual({ ok: true });
  });

  it("reports no blockers (no web process)", () => {
    expect(generation.blockers.map((blocker) => blocker.code)).toEqual([]);
    expect(declaredApp(generation.declared).app).not.toHaveProperty("port");
  });
});
