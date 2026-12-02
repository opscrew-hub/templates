/**
 * The catalog's checks: the whole tree, as a map of paths to bytes, into its templates or every
 * problem found. The catalog's CI and the control plane's loader run the same checks.
 */
import { parseDocument } from "yaml";
import type { z } from "zod";
import { type GenerationInputs, GenerationInputsSchema, inputsSchemaFor } from "./inputs";
import { findSecretShapes } from "./secrets";
import {
  CatalogFileSchema,
  IMAGE_PLACEHOLDER,
  TEMPLATE_SCHEMA_VERSION,
  type Template,
  TemplateSchema,
} from "./template";

/** One problem with the catalog: the path it is in and a plain sentence. */
export interface CatalogProblem {
  path: string;
  message: string;
}

/** A valid template with what generation needs. */
export interface CatalogEntry {
  template: Template;
  /** Its starter files, by path under its `files/` folder, as text. */
  files: Record<string, string>;
  /** The non-secret inputs CI generates it with. */
  sampleInputs: GenerationInputs;
}

/** A valid catalog's templates, by id, or every problem found. */
export type CatalogResult =
  | { ok: true; templates: CatalogEntry[] }
  | { ok: false; problems: CatalogProblem[] };

const KB = 1024;
const MAX_FILE_BYTES = 256 * KB;
const MAX_TEMPLATE_YAML_BYTES = 64 * KB;
const MAX_TEMPLATE_FILES = 50;

/** A word that is exactly one image placeholder. */
const WHOLE_PLACEHOLDER = new RegExp(`^${IMAGE_PLACEHOLDER.source}$`);

const SECRET_ADVICE =
  "a template never holds a secret's value; declare it under `secrets` and let the vault fill its variable";

type Report = (path: string, message: string) => void;

/**
 * Checks a catalog: `catalog.yaml` and every folder under `templates/`. Other paths (the schema
 * package, scripts, documents) are left alone. Returns the templates when nothing is wrong, else
 * every problem, in path order.
 */
export function validateCatalog(files: ReadonlyMap<string, Uint8Array>): CatalogResult {
  const problems: CatalogProblem[] = [];
  const report: Report = (path, message) => problems.push({ path, message });

  checkCatalogFile(files.get("catalog.yaml"), report);

  const folders = new Map<string, Map<string, Uint8Array>>();
  for (const path of [...files.keys()].sort()) {
    const match = /^templates\/([^/]+)\/(.+)$/.exec(path);
    if (match === null) continue;
    const [, folder = "", inner = ""] = match;
    const folderFiles = folders.get(folder) ?? new Map<string, Uint8Array>();
    folderFiles.set(inner, files.get(path) as Uint8Array);
    folders.set(folder, folderFiles);
  }

  const templates: CatalogEntry[] = [];
  const ids = new Map<string, string>();
  for (const [folder, folderFiles] of folders) {
    const { template, entry } = checkTemplate(folder, folderFiles, report);
    if (template !== undefined) {
      const path = `templates/${folder}/template.yaml`;
      const first = ids.get(template.id);
      if (first === undefined) ids.set(template.id, path);
      else {
        report(
          path,
          `has the id \`${template.id}\`, which ${first} has too; give each template its own id`,
        );
      }
    }
    if (entry !== undefined) templates.push(entry);
  }

  return problems.length > 0 ? { ok: false, problems } : { ok: true, templates };
}

function checkCatalogFile(content: Uint8Array | undefined, report: Report): void {
  const path = "catalog.yaml";
  if (content === undefined) {
    report(
      path,
      `is missing: the catalog's root needs \`catalog.yaml\` with \`schemaVersion: ${TEMPLATE_SCHEMA_VERSION}\``,
    );
    return;
  }
  const text = decodeText(content);
  if (text === undefined) {
    report(path, "is not UTF-8 text");
    return;
  }
  const parsed = parseYaml(text, path, report);
  if (!parsed.ok) return;
  const version = (parsed.value as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (typeof version === "number" && version !== TEMPLATE_SCHEMA_VERSION) {
    report(
      path,
      `is written for schema version ${version}, and this schema is version ${TEMPLATE_SCHEMA_VERSION}; the catalog and the schema must agree`,
    );
    return;
  }
  reportIssues(CatalogFileSchema.safeParse(parsed.value), path, report);
}

/**
 * Checks one template's folder: its template when `template.yaml` is valid, and its entry when its
 * folder and sample inputs are too.
 */
function checkTemplate(
  folder: string,
  files: ReadonlyMap<string, Uint8Array>,
  report: Report,
): { template?: Template; entry?: CatalogEntry } {
  const base = `templates/${folder}`;
  if (files.size > MAX_TEMPLATE_FILES) {
    report(base, `holds ${files.size} files; a template may hold at most ${MAX_TEMPLATE_FILES}`);
  }

  const texts = new Map<string, string>();
  for (const [name, content] of files) {
    const path = `${base}/${name}`;
    if (name === "template.yaml" && content.length > MAX_TEMPLATE_YAML_BYTES) {
      report(path, `is ${kb(content.length)} KB; a template.yaml may be at most 64 KB`);
      continue;
    }
    if (content.length > MAX_FILE_BYTES) {
      report(path, `is ${kb(content.length)} KB; a template's file may be at most 256 KB`);
      continue;
    }
    const text = decodeText(content);
    if (text === undefined) {
      report(path, "is not UTF-8 text: a template holds only text files");
      continue;
    }
    for (const { shape, line } of findSecretShapes(text)) {
      report(path, `line ${line} looks like ${shape}: ${SECRET_ADVICE}`);
    }
    texts.set(name, text);
  }

  if (!files.has("template.yaml")) {
    report(base, "has no template.yaml: each folder under templates/ is one template");
  }
  const template = readYamlFile(
    texts.get("template.yaml"),
    `${base}/template.yaml`,
    report,
    TemplateSchema,
  );
  if (template !== undefined && template.id !== folder) {
    report(
      `${base}/template.yaml`,
      `has the id \`${template.id}\`, but its folder is \`${folder}\`: name the folder after the id`,
    );
  }

  const starter: Record<string, string> = {};
  for (const [name, text] of texts) {
    if (!name.startsWith("files/")) continue;
    const file = name.slice("files/".length);
    checkStarterFile(file, text, template, `${base}/${name}`, report);
    starter[file] = text;
  }

  if (!files.has("sample-inputs.yaml")) {
    report(base, "has no sample-inputs.yaml: CI generates every template with its sample inputs");
  }
  const sampleInputs = readYamlFile(
    texts.get("sample-inputs.yaml"),
    `${base}/sample-inputs.yaml`,
    report,
    template === undefined ? GenerationInputsSchema : inputsSchemaFor(template),
  );

  if (template === undefined || sampleInputs === undefined || template.id !== folder) {
    return { template };
  }
  return { template, entry: { template, files: starter, sampleInputs } };
}

/**
 * A YAML file of a template's folder, parsed, checked for secret-shaped fields and against
 * `schema`. Undefined when it can't be used (too large, not text, or wrong).
 */
function readYamlFile<T>(
  text: string | undefined,
  path: string,
  report: Report,
  schema: z.ZodType<T>,
): T | undefined {
  if (text === undefined) return undefined;
  const parsed = parseYaml(text, path, report);
  if (!parsed.ok) return undefined;
  reportSecretFields(parsed.value, [], path, report);
  const result = schema.safeParse(parsed.value);
  reportIssues(result, path, report);
  return result.success ? result.data : undefined;
}

/**
 * Checks a starter file: every `{{` is an image placeholder naming one of the template's images,
 * and a Dockerfile names every image it builds from or copies from by placeholder.
 */
function checkStarterFile(
  file: string,
  text: string,
  template: Template | undefined,
  path: string,
  report: Report,
): void {
  const dockerfile = isDockerfile(file);
  const stages = new Set<string>();
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const at = `line ${index + 1}: `;
    for (const [, image = ""] of line.matchAll(IMAGE_PLACEHOLDER)) {
      if (template !== undefined && !Object.hasOwn(template.images, image)) {
        report(path, `${at}names the image \`${image}\`, which the template's \`images\` lacks`);
      }
    }
    if (line.replace(IMAGE_PLACEHOLDER, "").includes("{{")) {
      report(
        path,
        `${at}has \`{{\`, but starter files take only \`{{image:<name>}}\` placeholders`,
      );
    }
    if (!dockerfile) continue;

    const words = line.trim().split(/\s+/);
    const instruction = words[0]?.toUpperCase();
    const named = (image: string) =>
      WHOLE_PLACEHOLDER.test(image) || stages.has(image.toLowerCase());
    // `--from=` and a mount's `from=` may also name an earlier stage by its index.
    const pinned = (image: string) => named(image) || /^\d+$/.test(image);
    if (instruction === "FROM") {
      const [image = "", as, stage] = words.slice(1).filter((word) => !word.startsWith("--"));
      if (!named(image)) {
        report(
          path,
          `${at}\`FROM\` must name its image as \`{{image:<name>}}\` (or an earlier stage), so every image is pinned by its digest`,
        );
      }
      if (as?.toUpperCase() === "AS" && stage !== undefined) stages.add(stage.toLowerCase());
    } else if (instruction === "COPY" || instruction === "ADD") {
      for (const word of words) {
        if (word.startsWith("--from=") && !pinned(word.slice("--from=".length))) {
          report(
            path,
            `${at}\`--from=\` must name an earlier stage or an image as \`{{image:<name>}}\`, so every image is pinned by its digest`,
          );
        }
      }
    } else if (instruction === "RUN") {
      for (const word of words) {
        if (!word.startsWith("--mount=")) continue;
        const from = word
          .slice("--mount=".length)
          .split(",")
          .find((option) => option.startsWith("from="));
        if (from !== undefined && !pinned(from.slice("from=".length))) {
          report(
            path,
            `${at}a mount's \`from=\` must name an earlier stage or an image as \`{{image:<name>}}\`, so every image is pinned by its digest`,
          );
        }
      }
    }
  }
}

/** Whether a starter file is a Dockerfile: `Dockerfile`, `Dockerfile.<name>`, `<name>.Dockerfile` or `Containerfile`. */
function isDockerfile(file: string): boolean {
  const name = file.slice(file.lastIndexOf("/") + 1);
  return (
    name === "Dockerfile" ||
    name === "Containerfile" ||
    name.startsWith("Dockerfile.") ||
    name.endsWith(".Dockerfile")
  );
}

/** Reports every secret-shaped key or string in parsed YAML, naming its field. */
function reportSecretFields(
  value: unknown,
  field: (string | number)[],
  path: string,
  report: Report,
): void {
  const check = (text: string, at: (string | number)[]) => {
    for (const { shape } of findSecretShapes(text)) {
      report(
        path,
        `${at.length > 0 ? fieldName(at) : "the file"} looks like ${shape}: ${SECRET_ADVICE}`,
      );
    }
  };
  if (typeof value === "string") {
    check(value, field);
  } else if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) reportSecretFields(item, [...field, i], path, report);
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      check(key, [...field, key]);
      reportSecretFields(item, [...field, key], path, report);
    }
  }
}

/** Parses one YAML document; reports its first error with its line. */
function parseYaml(
  text: string,
  path: string,
  report: Report,
): { ok: true; value: unknown } | { ok: false } {
  const document = parseDocument(text, { prettyErrors: false });
  const [error] = [...document.errors, ...document.warnings];
  if (error !== undefined) {
    const line = text.slice(0, error.pos[0]).split("\n").length;
    report(path, `line ${line}: is not valid YAML: ${error.message}`);
    return { ok: false };
  }
  try {
    return { ok: true, value: document.toJS() };
  } catch (error) {
    report(path, `can't be read: ${(error as Error).message}`);
    return { ok: false };
  }
}

/** Reports a failed parse's issues, each with its field. */
function reportIssues(
  result: { success: boolean; error?: z.ZodError },
  path: string,
  report: Report,
): void {
  for (const issue of result.error?.issues ?? []) {
    const at = issue.path.filter((key) => typeof key !== "symbol") as (string | number)[];
    report(path, at.length > 0 ? `${fieldName(at)}: ${issue.message}` : issue.message);
  }
}

/** A field's name as a template's author reads it: `settings[0].env`. */
function fieldName(path: readonly (string | number)[]): string {
  return path
    .map((key, i) => (typeof key === "number" ? `[${key}]` : i === 0 ? key : `.${key}`))
    .join("");
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** `content` as text, or undefined when it isn't UTF-8. */
function decodeText(content: Uint8Array): string | undefined {
  try {
    return UTF8.decode(content);
  } catch {
    return undefined;
  }
}

function kb(bytes: number): number {
  return Math.ceil(bytes / KB);
}
