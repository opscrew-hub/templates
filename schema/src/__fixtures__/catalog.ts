import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { readTree } from "../../../scripts/read-tree";

/** The fixture catalog's folder: `catalog.yaml` and one fake template, `sample-app`. */
export const FIXTURE_CATALOG = fileURLToPath(new URL("./catalog", import.meta.url));

/** The fixture catalog as `validateCatalog` takes it. */
export function fixtureTree(): Promise<Map<string, Uint8Array>> {
  return readTree(FIXTURE_CATALOG, [
    "catalog.yaml",
    "catalog/game-controls.yaml",
    "catalog/game-consoles.yaml",
    "catalog/game-settings.yaml",
    "templates",
  ]);
}

/** A fresh copy of the fixture template's parsed `template.yaml`, for a test to change. */
// biome-ignore lint/suspicious/noExplicitAny: tests change the parsed YAML freely.
export function fixtureTemplate(): any {
  return parse(
    readFileSync(new URL("./catalog/templates/sample-app/template.yaml", import.meta.url), "utf8"),
  );
}

/** `text` as the bytes a tree holds. */
export function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
