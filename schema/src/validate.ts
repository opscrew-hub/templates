/**
 * The catalog's checks: the whole tree, as a map of paths to bytes, into its templates or every
 * problem found. The catalog's CI and the loader of OpsCrew's dashboard run the same checks.
 */
import { parseDocument } from "yaml";
import type { z } from "zod";
import {
  consoleGameOf,
  GAME_CONSOLES_CATALOG_FILE,
  GAME_RCON_DIALECTS,
  type GameConsoles,
  GameConsolesSchema,
  gameConsoleOf,
  gameHasZeroId,
} from "./game-consoles";
import {
  GAME_CONTROLS_CATALOG_FILE,
  GameControlCatalogSchema,
  type GameControlDescriptor,
  resolveGameControls,
} from "./game-controls";
import {
  GAME_SETTINGS_CATALOG_FILE,
  type GameSettings,
  GameSettingsSchema,
  gameSettingsProblem,
} from "./game-settings";
import { type GenerationInputs, GenerationInputsSchema, inputsSchemaFor } from "./inputs";
import { findSecretShapes, isPasswordField, maskSecretShapes } from "./secrets";
import {
  CatalogFileSchema,
  gameControlContextFor,
  IMAGE_PLACEHOLDER,
  IMAGE_PLACEHOLDERS,
  TEMPLATE_SCHEMA_VERSION,
  type Template,
  TemplateSchema,
  templateRuntime,
} from "./template";

/** One problem with the catalog: the path it is in and a plain sentence. */
export interface CatalogProblem {
  path: string;
  message: string;
}

/** A valid template with what generation needs. */
export interface CatalogEntry {
  template: Template;
  /** Its starter files, by path under its `files/` folder, as text (a null-prototype object). */
  files: Record<string, string>;
  /** The non-secret inputs CI generates it with. */
  sampleInputs: GenerationInputs;
}

/** A valid catalog's templates, by id, or every problem found. */
export type CatalogResult =
  | {
      ok: true;
      templates: CatalogEntry[];
      /** How each game takes RCON (`catalog/game-consoles.yaml`), when the catalog has the file. */
      gameConsoles?: GameConsoles;
      /** Each Docker game's settings (`catalog/game-settings.yaml`), when the catalog has the file. */
      gameSettings?: GameSettings;
    }
  | { ok: false; problems: CatalogProblem[] };

const KB = 1024;
const MAX_FILE_BYTES = 256 * KB;
const MAX_TEMPLATE_YAML_BYTES = 64 * KB;
const MAX_TEMPLATE_FILES = 50;

/** A word that is exactly one image placeholder. */
const WHOLE_PLACEHOLDER = new RegExp(`^${IMAGE_PLACEHOLDER.source}$`);

/** One part of a path under `templates/`: plain characters, never `.` or `..`. */
const PATH_PART = /^[A-Za-z0-9._-]+$/;

/** A Dockerfile's `--from=` or a mount's `from=`, in any case, quoted or not; its value. */
const FROM_OPTION = /(?<![A-Za-z0-9_])from=([^\s,]*)/gi;

/** A Dockerfile parser directive that changes how it is read or built: `escape` or `syntax`. */
const DIRECTIVE = /^\s*#\s*(escape|syntax)\s*=\s*(.*?)\s*$/i;

const UNPINNED = "so every image is pinned by its digest";

/** The core's declared app among the starter files generation emits; a template never has it. */
export const DECLARED_FILE = "opscrew/declared.yaml";

const SECRET_ADVICE =
  "a template never holds a secret's value; declare it under `secrets` and let the vault fill its variable";

type Report = (path: string, message: string) => void;

/** Options for {@link validateCatalog}. */
export interface ValidateCatalogOptions {
  /**
   * When true, a missing `catalog/game-controls.yaml` fails validation even if no template
   * declares `gameControls`. (Always fails closed when any template declares `gameControls`.)
   */
  requireGameControlsCatalog?: boolean;
  /** When true, a missing `catalog/game-consoles.yaml` fails validation. */
  requireGameConsolesCatalog?: boolean;
  /**
   * When true, a missing or unreadable `catalog/game-settings.yaml` fails validation. Otherwise a
   * file this version can't read, such as one with a later format, only leaves the settings out: a
   * description grants nothing, and no template depends on it.
   */
  requireGameSettingsCatalog?: boolean;
}

/**
 * Checks a catalog: `catalog.yaml`, `catalog/game-controls.yaml`, `catalog/game-consoles.yaml`,
 * `catalog/game-settings.yaml`, and every folder under `templates/`. Other paths (the schema
 * package, scripts, documents) are left alone. Returns the templates when nothing is wrong, else
 * every problem, in path order.
 */
export function validateCatalog(
  files: ReadonlyMap<string, Uint8Array>,
  options: ValidateCatalogOptions = {},
): CatalogResult {
  const problems: CatalogProblem[] = [];
  // No problem repeats a secret, whatever a message quotes (a key, a variable, an id).
  const report: Report = (path, message) =>
    problems.push({ path: maskSecretShapes(path), message: maskSecretShapes(message) });

  checkCatalogFile(files.get("catalog.yaml"), report);
  const hasGameControlsFile = files.has(GAME_CONTROLS_CATALOG_FILE);
  const sharedGameControls =
    readSharedFile(
      files.get(GAME_CONTROLS_CATALOG_FILE),
      GAME_CONTROLS_CATALOG_FILE,
      GameControlCatalogSchema,
      options.requireGameControlsCatalog === true ? "`schemaVersion: 1` and `descriptors`" : false,
      report,
    )?.descriptors ?? [];
  const gameConsoles = readSharedFile(
    files.get(GAME_CONSOLES_CATALOG_FILE),
    GAME_CONSOLES_CATALOG_FILE,
    GameConsolesSchema,
    options.requireGameConsolesCatalog === true
      ? "`schemaVersion: 1` and every game's classification"
      : false,
    report,
  );
  const gameSettings = readSharedFile(
    files.get(GAME_SETTINGS_CATALOG_FILE),
    GAME_SETTINGS_CATALOG_FILE,
    GameSettingsSchema,
    options.requireGameSettingsCatalog === true
      ? "`schemaVersion: 1` and every Docker game's settings"
      : false,
    options.requireGameSettingsCatalog === true ? report : () => {},
  );

  const folders = new Map<string, Map<string, Uint8Array>>();
  for (const path of [...files.keys()].sort()) {
    if (!path.startsWith("templates/")) continue;
    const parts = path.slice("templates/".length).split("/");
    if (!parts.every((part) => PATH_PART.test(part) && part !== "." && part !== "..")) {
      report(
        visible(path),
        "has a name OpsCrew doesn't take: each part of a template's path holds only letters, digits, `.`, `_` or `-`, and isn't `.` or `..`; rename it",
      );
      continue;
    }
    const match = /^templates\/([^/]+)\/(.+)$/.exec(path);
    if (match === null) continue;
    const [, folder = "", inner = ""] = match;
    const folderFiles = folders.get(folder) ?? new Map<string, Uint8Array>();
    folderFiles.set(inner, files.get(path) as Uint8Array);
    folders.set(folder, folderFiles);
  }

  const templates: CatalogEntry[] = [];
  const ids = new Map<string, string>();
  let anyTemplateUsesGameControls = false;
  for (const [folder, folderFiles] of folders) {
    const { template, entry } = checkTemplate(folder, folderFiles, sharedGameControls, report);
    if (template?.gameControls !== undefined) anyTemplateUsesGameControls = true;
    if (template !== undefined && gameConsoles !== undefined) {
      checkGameConsole(template, gameConsoles, `templates/${folder}/template.yaml`, report);
    }
    if (template !== undefined && gameSettings !== undefined) {
      const problem = gameSettingsProblem(template, gameSettings);
      if (problem !== undefined) report(`templates/${folder}/template.yaml`, problem);
    }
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
  if (!hasGameControlsFile && anyTemplateUsesGameControls && !options.requireGameControlsCatalog) {
    report(
      GAME_CONTROLS_CATALOG_FILE,
      `is missing: templates declaring \`gameControls\` require \`${GAME_CONTROLS_CATALOG_FILE}\` with \`schemaVersion: 1\``,
    );
  }

  return problems.length > 0
    ? { ok: false, problems }
    : {
        ok: true,
        templates,
        ...(gameConsoles !== undefined && { gameConsoles }),
        ...(gameSettings !== undefined && { gameSettings }),
      };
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
 * A file under `catalog/` that templates share, checked against `schema`. Undefined when it is
 * missing or wrong; `required` says what a missing one needs, or false when it may be missing.
 */
function readSharedFile<T>(
  content: Uint8Array | undefined,
  path: string,
  schema: z.ZodType<T>,
  required: string | false,
  report: Report,
): T | undefined {
  if (content === undefined) {
    if (required !== false) {
      report(path, `is missing: the catalog needs \`${path}\` with ${required}`);
    }
    return undefined;
  }
  if (content.length > MAX_FILE_BYTES) {
    report(path, `is ${kb(content.length)} KB; ${path} may be at most 256 KB`);
    return undefined;
  }
  const text = decodeText(content);
  if (text === undefined) {
    report(path, "is not UTF-8 text");
    return undefined;
  }
  for (const { shape, line } of findSecretShapes(text)) {
    report(path, `line ${line} looks like ${shape}: ${SECRET_ADVICE}`);
  }
  return readYamlFile(text, path, report, schema);
}

/**
 * Checks a game template against the consoles' file: its game is classified there, and a template
 * that takes commands over RCON is for a game verified to speak the template's protocol, which is
 * Source RCON when it names none, and says so when the game's answers carry no command's id.
 */
function checkGameConsole(
  template: Template,
  consoles: GameConsoles,
  path: string,
  report: Report,
): void {
  if (template.category !== "game" || templateRuntime(template) === "linuxgsm") return;
  const game = consoleGameOf(consoles, template);
  if (game === undefined) {
    report(
      path,
      `is for a game \`${GAME_CONSOLES_CATALOG_FILE}\` doesn't classify; add the game there, and this template under \`templates\` when its id isn't \`game-<shortname>\``,
    );
    return;
  }
  if (template.game?.rcon === undefined) return;
  const fact = gameConsoleOf(consoles, game);
  const protocol = template.game.rcon.protocol ?? "source";
  if (fact?.status === "verified" && fact.protocol === protocol) {
    if (gameHasZeroId(game) !== (template.game.rcon.zeroId === true)) {
      report(
        path,
        gameHasZeroId(game)
          ? `game.rcon.zeroId: must be \`true\`: \`${game}\`'s answers carry packet id 0 or the login's, so without it none arrives`
          : `game.rcon.zeroId: isn't for \`${game}\`, whose answers carry the command's id; remove it`,
      );
    }
    // Beside LinuxGSM's console RCON is for commands alone, which need no command set.
    if (template.game.console === "linuxgsm") return;
    const own = fact.dialect && GAME_RCON_DIALECTS[fact.dialect].docker ? fact.dialect : undefined;
    const { dialect } = template.game.rcon;
    if (dialect !== own) {
      report(
        path,
        own === undefined
          ? `game.rcon.dialect: is \`${dialect}\`, which isn't \`${game}\`'s in Docker; remove it`
          : `game.rcon.dialect: must be \`${own}\`, the command set OpsCrew acts on \`${game}\`'s players with`,
      );
    }
    return;
  }
  const wanted = protocol === "source" ? "Source RCON" : `\`${protocol}\``;
  report(
    path,
    `game.rcon: is for ${wanted}, but \`${GAME_CONSOLES_CATALOG_FILE}\` has \`${game}\` as ${fact?.status === "verified" ? `speaking \`${fact.protocol}\`` : fact?.status}; remove it, or verify the game first`,
  );
}

/**
 * Checks one template's folder: its template when `template.yaml` is valid, and its entry when its
 * folder and sample inputs are too.
 */
function checkTemplate(
  folder: string,
  files: ReadonlyMap<string, Uint8Array>,
  sharedGameControls: readonly GameControlDescriptor[],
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
  if (template?.gameControls !== undefined) {
    const context = gameControlContextFor(template);
    const resolved = resolveGameControls(
      sharedGameControls,
      template.gameControls.controls ?? [],
      context,
      { localDescriptors: template.gameControls.descriptors },
    );
    if (!resolved.ok) {
      for (const problem of resolved.problems) {
        report(`${base}/template.yaml`, `gameControls.${problem.path}: ${problem.message}`);
      }
    }
  }

  const isLinuxGsm = template !== undefined && templateRuntime(template) === "linuxgsm";
  const isMailcow = template !== undefined && templateRuntime(template) === "mailcow";
  // Without a prototype, a starter file named `__proto__` is an ordinary entry.
  const starter: Record<string, string> = Object.create(null);
  for (const [name, text] of texts) {
    if (!name.startsWith("files/")) continue;
    const file = name.slice("files/".length);
    if (file === DECLARED_FILE) {
      report(
        `${base}/${name}`,
        "is written by generation: it is the core's declared app, made from template.yaml; remove it",
      );
    }
    if (isLinuxGsm && isDockerfile(file)) {
      report(
        `${base}/${name}`,
        "bare-metal LinuxGSM templates run without Docker and must not ship a Dockerfile; remove it",
      );
    } else if (isMailcow && isDockerfile(file)) {
      report(
        `${base}/${name}`,
        "mailcow templates use mailcow's own installer and must not ship a Dockerfile; remove it",
      );
    } else {
      checkStarterFile(file, text, template, `${base}/${name}`, report);
    }
    starter[file] = text;
  }
  if (template !== undefined && !isLinuxGsm && !isMailcow && texts.has("files/Dockerfile")) {
    checkWorkdir(template, texts.get("files/Dockerfile") ?? "", `${base}/files/Dockerfile`, report);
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
 * and a Dockerfile takes every image by placeholder.
 */
function checkStarterFile(
  file: string,
  text: string,
  template: Template | undefined,
  path: string,
  report: Report,
): void {
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const at = `line ${index + 1}: `;
    for (const [, image = ""] of line.matchAll(IMAGE_PLACEHOLDERS)) {
      if (template !== undefined && !Object.hasOwn(template.images, image)) {
        report(path, `${at}names the image \`${image}\`, which the template's \`images\` lacks`);
      }
    }
    if (line.replace(IMAGE_PLACEHOLDERS, "").includes("{{")) {
      report(
        path,
        `${at}has \`{{\`, but starter files take only \`{{image:<name>}}\` placeholders`,
      );
    }
  }
  if (isDockerfile(file)) checkDockerfile(lines, path, report);
}

/**
 * Checks that a Dockerfile takes every image by placeholder: its `FROM` lines, and every `--from=`
 * and mount `from=` on any instruction (`ONBUILD` too), across continued lines. The `escape`
 * directive is refused, so `\` always continues a line; a `syntax` directive names its image by
 * placeholder too.
 */
function checkDockerfile(lines: readonly string[], path: string, report: Report): void {
  for (const [index, line] of lines.entries()) {
    const [, directive = "", value = ""] = DIRECTIVE.exec(line) ?? [];
    const at = `line ${index + 1}: `;
    if (directive.toLowerCase() === "escape") {
      report(
        path,
        `${at}the \`escape\` parser directive isn't taken in starter Dockerfiles; continue lines with \`\\\``,
      );
    } else if (directive !== "" && !WHOLE_PLACEHOLDER.test(value)) {
      report(
        path,
        `${at}the \`syntax\` parser directive must name its image as \`{{image:<name>}}\`, ${UNPINNED}`,
      );
    }
  }

  const stages = new Set<string>();
  const named = (image: string) => WHOLE_PLACEHOLDER.test(image) || stages.has(image.toLowerCase());
  for (const instruction of instructions(lines)) {
    const at = `line ${instruction.line}: `;
    const words = instruction.text.split(/\s+/);
    if (words[0]?.toUpperCase() === "FROM") {
      const [image = "", as, stage] = words.slice(1).filter((word) => !word.startsWith("--"));
      if (!named(image)) {
        report(
          path,
          `${at}\`FROM\` must name its image as \`{{image:<name>}}\` (or an earlier stage), ${UNPINNED}`,
        );
      }
      if (as?.toUpperCase() === "AS" && stage !== undefined) stages.add(stage.toLowerCase());
    }
    for (const [, value = ""] of instruction.text.matchAll(FROM_OPTION)) {
      const image = value.replace(/["']/g, "");
      if (!named(image) && !/^\d+$/.test(image)) {
        report(
          path,
          `${at}\`--from=\` and a mount's \`from=\` must name an earlier stage, its index or an image as \`{{image:<name>}}\`, ${UNPINNED}`,
        );
      }
    }
  }
}

/**
 * Checks that the root Dockerfile's last stage works in the template's `workdir` when the template
 * keeps `storage`: the core reads the app's folder from that `WORKDIR` and keeps `storage.files.dir`
 * relative to it, so the declared app's folder means what the template's does.
 */
function checkWorkdir(template: Template, text: string, path: string, report: Report): void {
  if ((template.storage ?? []).length === 0 || template.workdir === undefined) return;
  const found = lastStageWorkdir(text.split(/\r?\n/));
  if (found === template.workdir) return;
  const fix = `add \`WORKDIR ${template.workdir}\`, the template's \`workdir\`, to the last stage`;
  report(
    path,
    found === undefined
      ? `its last stage sets no \`WORKDIR\` the core can read (an absolute path, or one relative to an earlier \`WORKDIR\` of that stage, without variables), and the core keeps \`storage\` relative to it: ${fix}`
      : `its last stage's \`WORKDIR\` is \`${found}\`, but the template's \`workdir\` is \`${template.workdir}\`, and the core keeps \`storage\` relative to that \`WORKDIR\`: ${fix}, or correct \`workdir\``,
  );
}

/**
 * The working folder of a Dockerfile's last stage, as the core's detection reads it (core 066,
 * `dockerfileWorkdir`): its last `WORKDIR`, a relative one resolved against the one before it in
 * that stage. Undefined when the stage sets none, when a relative one has nothing before it, or
 * when the value holds a variable or a space.
 */
function lastStageWorkdir(lines: readonly string[]): string | undefined {
  const texts = instructions(lines).map(({ text }) => text);
  const stage = texts.slice(texts.findLastIndex((text) => /^FROM\s/i.test(text)) + 1);
  let parts: string[] | undefined;
  for (const text of stage) {
    const match = /^WORKDIR\s+(.+)$/i.exec(text);
    if (match === null) continue;
    const value = (match[1] ?? "").trim().replace(/^(["'])(.*)\1$/, "$2");
    if (value.includes("$") || /\s/.test(value)) parts = undefined;
    else if (value.startsWith("/")) parts = resolvePath([], value);
    else parts = parts && resolvePath(parts, value);
  }
  return parts && `/${parts.join("/")}`;
}

/** `path`'s parts resolved against `base`'s, as POSIX resolves them: `.` and `..` folded in. */
function resolvePath(base: readonly string[], path: string): string[] {
  const parts = [...base];
  for (const part of path.split("/")) {
    if (part === ".." && parts.length > 0) parts.pop();
    else if (part !== "" && part !== "." && part !== "..") parts.push(part);
  }
  return parts;
}

/**
 * A Dockerfile's instructions with their continued lines joined, as Docker reads them: comments
 * and blank lines are left out, inside a continuation too. Each starts at its first line.
 */
export function instructions(lines: readonly string[]): { line: number; text: string }[] {
  const found: { line: number; text: string }[] = [];
  let current: { line: number; text: string } | undefined;
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const continued = line.endsWith("\\");
    const part = continued ? line.slice(0, -1) : line;
    current =
      current === undefined
        ? { line: index + 1, text: part }
        : { line: current.line, text: `${current.text} ${part}` };
    if (!continued) {
      found.push(current);
      current = undefined;
    }
  }
  if (current !== undefined) found.push(current);
  return found;
}

/**
 * Whether a starter file is a Dockerfile, in any case: `Dockerfile`, `Dockerfile.<name>`,
 * `Dockerfile-<name>`, `<name>.Dockerfile` or `Containerfile`.
 */
function isDockerfile(file: string): boolean {
  const name = file.slice(file.lastIndexOf("/") + 1).toLowerCase();
  return (
    name === "dockerfile" ||
    name === "containerfile" ||
    name.startsWith("dockerfile.") ||
    name.startsWith("dockerfile-") ||
    name.endsWith(".dockerfile")
  );
}

/**
 * Reports every secret in parsed YAML: a secret-shaped string, a secret-shaped key (naming the
 * field it is under, never the key), and a credential written out under a credential's key.
 */
function reportSecretFields(
  value: unknown,
  field: (string | number)[],
  path: string,
  report: Report,
): void {
  const advise = (subject: string, shape: string) =>
    report(path, `${subject} looks like ${shape}: ${SECRET_ADVICE}`);
  if (typeof value === "string") {
    for (const { shape } of findSecretShapes(value)) {
      advise(field.length > 0 ? fieldName(field) : "the file", shape);
    }
  } else if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) reportSecretFields(item, [...field, i], path, report);
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      for (const { shape } of findSecretShapes(key)) {
        advise(field.length > 0 ? `a key under ${fieldName(field)}` : "a top-level key", shape);
      }
      if (isPasswordField(key, item)) {
        advise(fieldName([...field, key]), "a credential assignment");
      }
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
    const field = fieldName(issue.path);
    report(path, field !== "" ? `${field}: ${issue.message}` : issue.message);
  }
}

/**
 * A field's name as a template's author reads it, `settings[0].env`, with secret-shaped keys
 * masked; empty for the whole value. Takes a zod issue's path as it is (symbols are left out).
 */
export function fieldName(path: readonly PropertyKey[]): string {
  return path
    .filter((key): key is string | number => typeof key !== "symbol")
    .map((key, i) => {
      if (typeof key === "number") return `[${key}]`;
      const name = findSecretShapes(key).length > 0 ? "<secret>" : key;
      return i === 0 ? name : `.${name}`;
    })
    .join("");
}

/** `path` with every character but printable ASCII as its code, such as `\u{202e}`. */
function visible(path: string): string {
  return path.replace(/[^\x20-\x7e]/gu, (c) => `\\u{${c.codePointAt(0)?.toString(16)}}`);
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
