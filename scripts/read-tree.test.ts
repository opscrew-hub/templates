import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { FIXTURE_CATALOG } from "../schema/src/__fixtures__/catalog";
import { validateCatalog } from "../schema/src/index";
import { readTree } from "./read-tree";

const base = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "catalog-read-tree-"));

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("readTree", () => {
  it("reads files and folders into POSIX paths relative to the root, sorted", async () => {
    const tree = await readTree(FIXTURE_CATALOG, ["catalog.yaml", "templates"]);
    expect([...tree.keys()]).toEqual([
      "catalog.yaml",
      "templates/sample-app/files/Dockerfile",
      "templates/sample-app/files/config.php",
      "templates/sample-app/sample-inputs.yaml",
      "templates/sample-app/template.yaml",
    ]);
    expect(tree.get("catalog.yaml")).toEqual(
      new Uint8Array(readFileSync(join(FIXTURE_CATALOG, "catalog.yaml"))),
    );
  });

  it("reads one template's folder", async () => {
    const tree = await readTree(FIXTURE_CATALOG, ["templates/sample-app/files"]);
    expect([...tree.keys()]).toEqual([
      "templates/sample-app/files/Dockerfile",
      "templates/sample-app/files/config.php",
    ]);
  });

  it("leaves out a path that doesn't exist, for the checks to report", async () => {
    const tree = await readTree(FIXTURE_CATALOG, ["catalog.yaml", "templates/missing"]);
    expect([...tree.keys()]).toEqual(["catalog.yaml"]);
  });

  it("gives the tree validateCatalog takes", async () => {
    const result = validateCatalog(await readTree(FIXTURE_CATALOG, ["catalog.yaml", "templates"]));
    expect(result.ok).toBe(true);
  });

  it("refuses a link inside the tree, naming it", async () => {
    const root = join(base, "linked");
    cpSync(FIXTURE_CATALOG, root, { recursive: true });
    mkdirSync(join(base, "outside"));
    // A junction needs no privilege on Windows; elsewhere it is an ordinary symbolic link.
    symlinkSync(join(base, "outside"), join(root, "templates/sample-app/files/out"), "junction");
    await expect(readTree(root, ["catalog.yaml", "templates"])).rejects.toThrow(
      "templates/sample-app/files/out is a link",
    );
  });

  it("refuses a given path that is itself a link", async () => {
    const root = join(base, "top");
    mkdirSync(root);
    symlinkSync(FIXTURE_CATALOG, join(root, "templates"), "junction");
    await expect(readTree(root, ["templates"])).rejects.toThrow("templates is a link");
  });
});
