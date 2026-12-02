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

describe("@opscrew/templates", () => {
  it("does no I/O: its sources import only zod, yaml and each other", () => {
    const files = sources();
    expect(files).toContain("index.ts");
    for (const file of files) {
      const text = readFileSync(new URL(file, SOURCE), "utf8");
      const imports = [...text.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map(
        (match) => match[1],
      );
      for (const specifier of imports) {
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
