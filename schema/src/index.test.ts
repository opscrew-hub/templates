import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as templates from "./index";

const SOURCE = new URL("./", import.meta.url);

/** The package's own sources: what the control plane copies (no tests, no fixtures). */
function sources(): string[] {
  return readdirSync(SOURCE, { recursive: true, encoding: "utf8" })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))
    .filter((path) => !path.split("/").includes("__fixtures__"));
}

/**
 * The modules a source imports: its `import` and `export … from` statements, side-effect imports
 * and dynamic `import()`. A string that merely holds `from "` is no import.
 */
function importsOf(text: string): string[] {
  return [
    ...text.matchAll(/^\s*(?:import|export)\s[^"'`;]*?\bfrom\s*["']([^"']+)["']/gm),
    ...text.matchAll(/^\s*import\s*["']([^"']+)["']/gm),
    ...text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g),
  ].map((match) => match[1] ?? "");
}

describe("importsOf", () => {
  it("finds import and export statements, on one line or several", () => {
    const text = [
      `import { z } from "zod";`,
      `import type { A } from "./a";`,
      "import {",
      "  b,",
      "  c,",
      `} from "./b";`,
      `export { d } from "./d";`,
      `export * from "./e";`,
      `import "./side";`,
      `const f = await import("./f");`,
    ].join("\n");
    expect(importsOf(text).sort()).toEqual(["./a", "./b", "./d", "./e", "./f", "./side", "zod"]);
  });

  it("finds nothing in a string that holds `from` before a quote", () => {
    const text = [
      "const message = 'give it a value, or a domain to fill it from';",
      `  message: "a domain to fill it from",`,
      `  code: "custom",`,
      `const other = "./x";`,
    ].join("\n");
    expect(importsOf(text)).toEqual([]);
  });
});

describe("@opscrew/templates", () => {
  it("does no I/O: its sources import only zod, yaml and each other", () => {
    const files = sources();
    expect(files).toContain("index.ts");
    for (const file of files) {
      const text = readFileSync(new URL(file, SOURCE), "utf8");
      for (const specifier of importsOf(text)) {
        expect(`${file}: ${specifier}`).toMatch(/: (?:zod|yaml|\.\/[\w-]+)$/);
      }
      expect(text, file).not.toMatch(/["']node:/);
    }
  });

  it("exports the schema, the checks and the version", () => {
    expect(templates.TEMPLATE_SCHEMA_VERSION).toBe(1);
    for (const name of [
      "TemplateSchema",
      "CatalogFileSchema",
      "SmtpUseSchema",
      "SmtpSettingsSchema",
      "GenerationInputsSchema",
      "inputsSchemaFor",
      "findSecretShapes",
      "validateCatalog",
      "SHARED_ACTIONS",
      "IMAGE_PLACEHOLDER",
      "CAP_ADD_ALLOWLIST",
      "CAP_ADD_KEPT_ON",
    ]) {
      expect(templates, name).toHaveProperty(name);
    }
  });

  it("exports an image placeholder pattern without lastIndex state", () => {
    expect(templates.IMAGE_PLACEHOLDER.global).toBe(false);
    expect(templates.IMAGE_PLACEHOLDER.sticky).toBe(false);
    expect(templates.IMAGE_PLACEHOLDER.test("FROM {{image:app}}")).toBe(true);
    expect(templates.IMAGE_PLACEHOLDER.test("FROM {{image:app}}")).toBe(true);
  });
});
