import { fileURLToPath } from "node:url";
import { beforeAll, expect, it } from "vitest";
import { type CatalogEntry, declaredApp, generate, validateCatalog } from "../schema/src/index";
import { readTree } from "./read-tree";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567", coreVersion: "0.2.18" };

let templates: CatalogEntry[];

beforeAll(async () => {
  const result = validateCatalog(
    await readTree(ROOT, ["catalog.yaml", "catalog/game-controls.yaml", "templates"]),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  templates = result.templates;
}, 60_000);

/** The folders a template keeps whose snapshot stops what writes to them. */
const stopped = (entry: CatalogEntry) =>
  (entry.template.storage ?? []).filter((folder) => folder.snapshot === "stopped");

/**
 * Without a value a server copies a folder while the app runs, which breaks a database in it. Games
 * are the exception: `overlays/games` says which has a database, and the others have none.
 */
it("says of every folder it keeps how a snapshot copies it", () => {
  const silent = templates
    .filter(({ template }) => template.category !== "game")
    .flatMap(({ template }) =>
      (template.storage ?? [])
        .filter((folder) => folder.snapshot === undefined)
        .map((folder) => `${template.id}: ${folder.path}`),
    );
  expect(silent).toEqual([]);
});

it("stops these for a snapshot, because a database writes to the folder", () => {
  expect(templates.filter((entry) => stopped(entry).length > 0).map((e) => e.template.id)).toEqual([
    "azuracast",
    "forgejo",
    "game-fivem",
    "game-mcb",
    "game-pz",
    "game-rust",
    "gitea",
    "home-assistant",
    "immich",
    "jellyfin",
    "maubot",
    "sopel",
    "stalwart",
  ]);
});

/** A Portainer can't stop them, and the core refuses `stopped` there. */
it("copies the app's own folder on a Portainer while it runs, never leaving it without a backup", () => {
  const onPortainer = templates
    .filter((entry) => stopped(entry).length > 0 && entry.template.targets?.includes("portainer"))
    .map((entry) => {
      const { template, files, sampleInputs } = entry;
      const generated = generate(template, files, sampleInputs, {
        ...CATALOG,
        target: "portainer",
      });
      if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
      const { storage } = declaredApp(generated.generation.declared);
      if (storage === undefined) throw new Error(`${template.id} keeps a folder`);
      const choices =
        "files" in storage ? [storage.files.snapshot] : storage.volumes.map((v) => v.snapshot);
      return [template.id, choices];
    });
  expect(Object.fromEntries(onPortainer)).toEqual({
    forgejo: ["live"],
    gitea: ["live"],
    "home-assistant": ["live"],
    // Its photos and nightly dumps, not PostgreSQL's files: docs/immich.md restores from a dump.
    immich: ["live", "live", "none", "none"],
    jellyfin: ["live"],
    maubot: ["live"],
  });
});
