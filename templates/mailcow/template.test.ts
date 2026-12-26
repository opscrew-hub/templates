import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  type CatalogEntry,
  DECLARED_FILE,
  type Generation,
  generate,
  validateCatalog,
} from "../../schema/src/index";
import { coreCheck, MAILCOW_CORE } from "../../scripts/core-check";
import { readTree } from "../../scripts/read-tree";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };

let entry: CatalogEntry;
let generation: Generation;
let previewOnly: Generation;

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", "templates/mailcow"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("the catalog has the mailcow template");
  entry = found;

  const generated = generate(entry.template, entry.files, entry.sampleInputs, {
    ...CATALOG,
    coreVersion: MAILCOW_CORE,
  });
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems, null, 2));
  generation = generated.generation;

  const older = generate(entry.template, entry.files, entry.sampleInputs, {
    ...CATALOG,
    coreVersion: "0.2.17",
  });
  if (!older.ok) throw new Error(JSON.stringify(older.problems, null, 2));
  previewOnly = older.generation;
});

describe("the mailcow template", () => {
  it("validates as an available mail server template using the mailcow runtime", () => {
    expect(entry.template.id).toBe("mailcow");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.category).toBe("mail");
    expect(entry.template.runtime).toBe("mailcow");
    expect(entry.template.version).toBe("2026-12a");
    expect(entry.template.targets).toEqual(["server"]);
    expect(entry.template.images).toEqual({});
  });

  it("generates opscrew/declared.yaml for OpsCrew 0.2.18 with no Dockerfile", () => {
    expect(Object.keys(generation.files).sort()).toEqual(["README.md", DECLARED_FILE]);
    expect(generation.declared).toEqual({
      schemaVersion: 1,
      mailServer: {
        runtime: "mailcow",
        hostname: "mail.example.com",
        domain: "example.com",
        timezone: "Europe/Berlin",
      },
    });
    expect(parse(generation.files[DECLARED_FILE] ?? "")).toEqual(generation.declared);
    expect(generation.variables).toEqual({});
    expect(generation.generatedSecrets).toEqual([]);
    expect(generation.pins).toEqual({});
  });

  it("keeps the mail server requirements, ports, and mail records for preflight", () => {
    expect(generation.requirements.resources).toEqual({
      memoryMb: { minimum: 6144, recommended: 8192 },
      diskGb: 20,
    });
    expect(generation.requirements.ports?.map((p) => p.port)).toEqual([
      25, 80, 110, 143, 443, 465, 587, 993, 995, 4190,
    ]);
    expect(generation.requirements.provides).toEqual({
      smtp: { submission: 587, implicitTls: 465 },
    });
    expect(generation.requirements.mail).toEqual({
      inbound: true,
      outbound: true,
      records: ["mx", "spf", "dkim", "dmarc", "ptr"],
    });
  });

  it("states what mailcow needs before deploy in its generated README", () => {
    const readme = generation.files["README.md"] ?? "";
    expect(readme).toContain("server of its own");
    expect(readme).toContain("6 GB");
    expect(readme).toContain("20 GB");
    expect(readme).toContain("port 25");
    expect(readme).toContain("reverse DNS");
  });

  it("passes the OpsCrew 0.2.18 core check and clears blockers at 0.2.18", () => {
    expect(coreCheck(generation.declared, MAILCOW_CORE)).toEqual({ ok: true });
    expect(generation.blockers).toEqual([]);
  });

  it("stays preview only with blocker G10 naming OpsCrew 0.2.18 on older OpsCrew releases", () => {
    expect(previewOnly.blockers).toEqual([
      expect.objectContaining({
        code: "G10",
        message: expect.stringContaining("0.2.18"),
      }),
    ]);
  });
});
