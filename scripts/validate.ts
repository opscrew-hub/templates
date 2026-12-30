/**
 * `pnpm validate [templates/<id>]`: the catalog's CI. Reads the tree (or one template's folder
 * with `catalog.yaml`), runs `validateCatalog`, then generates each template with its sample
 * inputs, for the released core, the next one and the newest on each target, and runs the core check
 * of each on its `opscrew/declared.yaml`. Prints every problem with its
 * path and exits 1 on any.
 */
import { execFileSync } from "node:child_process";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import {
  type CatalogProblem,
  DECLARED_FILE,
  GAME_CONSOLES_CATALOG_FILE,
  GAME_CONTROLS_CATALOG_FILE,
  GAME_SETTINGS_CATALOG_FILE,
  type Generation,
  generate,
  type Template,
  templateRuntime,
  validateCatalog,
} from "../schema/src/index";
import {
  CORE_TAG,
  type CoreSchema,
  coreCheck,
  LATEST_CORE,
  LINUXGSM_CORE,
  NEXT_CORE,
} from "./core-check";

/** The core check's shape, so a test can stand in for it. */
type CoreCheck = (
  declared: unknown,
  core: CoreSchema,
) => { ok: true } | { ok: false; problems: string[] };

/** One generation the catalog checks; `target` only for a core whose output depends on it. */
interface Check {
  coreVersion: string | undefined;
  core: CoreSchema;
  target?: Template["targets"][number];
}

/**
 * Each generation the catalog checks: for no core version (every released core), and for the
 * next release, each against that release's schema.
 */
const CHECKS: Check[] = [
  { coreVersion: undefined, core: CORE_TAG },
  { coreVersion: NEXT_CORE, core: NEXT_CORE },
];

import { readTree } from "./read-tree";

/**
 * The folders a declared app for a Portainer copies while the app is stopped. The core refuses that
 * there in a rule its JSON schema can't hold.
 */
export function stoppedFolders(declared: {
  storage?: {
    files?: { snapshot?: string };
    volumes?: { name: string; snapshot?: string }[];
  };
}): string[] {
  const refused = "can't have `snapshot: stopped` on a Portainer";
  return [
    ...(declared.storage?.files?.snapshot === "stopped" ? [`storage.files: ${refused}`] : []),
    ...(declared.storage?.volumes ?? [])
      .filter((volume) => volume.snapshot === "stopped")
      .map(({ name }) => `storage.volumes: ${name} ${refused}`),
  ];
}

/** One template generated with its sample inputs, for no core version. */
export interface Generated {
  id: string;
  sha256: string;
  blockers: string[];
}

/**
 * Checks a tree: every problem, and each template generated when the catalog is valid. `check` is
 * the core check; tests replace it.
 */
export function validateTree(
  files: ReadonlyMap<string, Uint8Array>,
  commit: string,
  check: CoreCheck = coreCheck,
): { problems: CatalogProblem[]; generated: Generated[] } {
  const catalog = validateCatalog(files, {
    requireGameControlsCatalog: true,
    requireGameConsolesCatalog: true,
    requireGameSettingsCatalog: true,
  });
  if (!catalog.ok) return { problems: catalog.problems, generated: [] };

  const problems: CatalogProblem[] = [];
  const generated: Generated[] = [];
  for (const { template, files: starter, sampleInputs } of catalog.templates) {
    const base = `templates/${template.id}`;
    let first: Generation | undefined;
    let fits = true;
    const runtime = templateRuntime(template);
    const checks: Check[] =
      runtime === "linuxgsm"
        ? [...CHECKS, { coreVersion: LINUXGSM_CORE, core: LINUXGSM_CORE }]
        : [
            ...CHECKS,
            ...template.targets.map(
              (target): Check => ({
                coreVersion: LATEST_CORE,
                core: LATEST_CORE,
                target,
              }),
            ),
          ];
    for (const { coreVersion, core, target } of checks) {
      const result = generate(template, starter, sampleInputs, { commit, coreVersion, target });
      if (!result.ok) {
        for (const { path, message } of result.problems) {
          problems.push({
            path: `${base}/sample-inputs.yaml`,
            message: path === "" ? message : `${path}: ${message}`,
          });
        }
        fits = false;
        break;
      }
      first ??= result.generation;
      // Older core releases cannot deploy bare-metal LinuxGSM (G9, needs 0.2.16) or dedicated
      // mailcow (G10, needs 0.2.18), so skip running older schemas against them; the target
      // release clears the blocker and checks the generated declared app.
      if (
        result.generation.blockers.some(
          (blocker) => blocker.code === "G9" || blocker.code === "G10",
        )
      ) {
        continue;
      }
      const declared = parse(result.generation.files[DECLARED_FILE] ?? "");
      const checked = check(declared, core);
      const refused = [
        ...(checked.ok ? [] : checked.problems),
        ...(target === "portainer" ? stoppedFolders(declared) : []),
      ];
      if (refused.length === 0) continue;
      fits = false;
      for (const problem of refused) {
        problems.push({
          path: `${base}/template.yaml`,
          message: `its generated opscrew/declared.yaml${coreVersion === undefined ? "" : ` for core ${coreVersion}${target === undefined ? "" : ` on a ${target}`}`} doesn't fit the core's declared.schema.json (${core}): ${problem}`,
        });
      }
    }
    if (!fits || first === undefined) continue;
    generated.push({
      id: template.id,
      sha256: first.sha256,
      blockers: first.blockers.map((blocker) => blocker.code),
    });
  }
  return { problems, generated };
}

/** The catalog's root: this script's parent folder. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The commit checked out in `root`, or `uncommitted` outside a Git checkout. */
function headCommit(root: string): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "uncommitted";
  }
}

/** Runs the check on `args` (at most one template folder); returns the exit code. */
export async function main(
  args: readonly string[],
  options: { root?: string; commit?: string; print?: (line: string) => void } = {},
): Promise<number> {
  const root = options.root ?? ROOT;
  const print = options.print ?? ((line: string) => console.log(line));
  const usage = "give no path for the whole catalog, or one template's folder, `templates/<id>`";
  if (args.length > 1) {
    print(`pnpm validate takes at most one path: ${usage}.`);
    return 1;
  }

  const shared = [
    "catalog.yaml",
    GAME_CONTROLS_CATALOG_FILE,
    GAME_CONSOLES_CATALOG_FILE,
    GAME_SETTINGS_CATALOG_FILE,
  ];
  let folder = "templates";
  const [arg] = args;
  if (arg !== undefined) {
    folder = relative(root, resolve(root, arg)).replaceAll("\\", "/");
    if (!/^templates\/[^/]+$/.test(folder)) {
      print(`${arg}: is not a template's folder; ${usage}.`);
      return 1;
    }
  }

  const files = await readTree(root, [...shared, folder]);
  const problems: CatalogProblem[] = [];
  if (arg !== undefined && [...files.keys()].every((path) => shared.includes(path))) {
    problems.push({ path: folder, message: "has no files: check the template's folder" });
  }
  const result = validateTree(files, options.commit ?? headCommit(root));
  problems.push(...result.problems);

  for (const { path, message } of problems) print(`${path}: ${message}`);
  for (const { id, sha256, blockers } of result.generated) {
    print(`templates/${id}: generated, sha256 ${sha256}, blockers ${blockers.join(", ")}`);
  }
  const count = result.generated.length;
  const templates = `${count} template${count === 1 ? "" : "s"} checked`;
  print(
    problems.length === 0
      ? `${templates}, no problems.`
      : `${templates}, ${problems.length} problem${problems.length === 1 ? "" : "s"}.`,
  );
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
