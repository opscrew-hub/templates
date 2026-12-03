/**
 * `pnpm validate [templates/<id>]`: the catalog's CI. Reads the tree (or one template's folder
 * with `catalog.yaml`), runs `validateCatalog`, then generates each template with its sample
 * inputs and runs the core check on its `opscrew/declared.yaml`. Prints every problem with its
 * path and exits 1 on any.
 */
import { execFileSync } from "node:child_process";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { type CatalogProblem, DECLARED_FILE, generate, validateCatalog } from "../schema/src/index";
import { CORE_TAG, coreCheck } from "./core-check";

/** The core check's shape, so a test can stand in for it. */
type CoreCheck = (declared: unknown) => { ok: true } | { ok: false; problems: string[] };

import { readTree } from "./read-tree";

/** One template generated with its sample inputs. */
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
  const catalog = validateCatalog(files);
  if (!catalog.ok) return { problems: catalog.problems, generated: [] };

  const problems: CatalogProblem[] = [];
  const generated: Generated[] = [];
  for (const { template, files: starter, sampleInputs } of catalog.templates) {
    const base = `templates/${template.id}`;
    const result = generate(template, starter, sampleInputs, { commit });
    if (!result.ok) {
      for (const { path, message } of result.problems) {
        problems.push({
          path: `${base}/sample-inputs.yaml`,
          message: path === "" ? message : `${path}: ${message}`,
        });
      }
      continue;
    }
    const checked = check(parse(result.generation.files[DECLARED_FILE] ?? ""));
    if (!checked.ok) {
      for (const problem of checked.problems) {
        problems.push({
          path: `${base}/template.yaml`,
          message: `its generated opscrew/declared.yaml doesn't fit the core's declared.schema.json (${CORE_TAG}): ${problem}`,
        });
      }
      continue;
    }
    generated.push({
      id: template.id,
      sha256: result.generation.sha256,
      blockers: result.generation.blockers.map((blocker) => blocker.code),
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

  let paths = ["catalog.yaml", "templates"];
  const [arg] = args;
  if (arg !== undefined) {
    const folder = relative(root, resolve(root, arg)).replaceAll("\\", "/");
    if (!/^templates\/[^/]+$/.test(folder)) {
      print(`${arg}: is not a template's folder; ${usage}.`);
      return 1;
    }
    paths = ["catalog.yaml", folder];
  }

  const files = await readTree(root, paths);
  const problems: CatalogProblem[] = [];
  if (arg !== undefined && ![...files.keys()].some((path) => path !== "catalog.yaml")) {
    problems.push({ path: paths[1] ?? arg, message: "has no files: check the template's folder" });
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
