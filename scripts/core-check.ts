/**
 * The core check: a generated declared app against the core's published `declared.schema.json`,
 * copied from the core's revision `scripts/__fixtures__/core/SOURCE.md` names. It proves the
 * declared app uses the core's field names and values, and none of the fields design sets.
 * Cross-field rules are the core's zod, which runs when the user's Actions read the file.
 */
import { readFileSync } from "node:fs";
import { fromJSONSchema, type z } from "zod";
import { fieldName } from "../schema/src/index";

/**
 * The core's release tag the copied `declared.schema.json` comes from (matches the CLI version the
 * workflow of OpsCrew's dashboard pins).
 */
export const CORE_TAG = "v0.2.14" as const;

/**
 * The core release whose `declared.schema.json` takes public ports, volumes and companions:
 * copied from the core's main branch before its tag, as `SOURCE.md` says, to check what generation
 * writes for it.
 */
export const NEXT_CORE = "0.2.15";

/**
 * The core release whose `declared.schema.json` takes bare-metal LinuxGSM game servers
 * (`game.runtime: "linuxgsm"`, `game.linuxgsm`, widened 54-package `aptPackages`; core feature 082).
 */
export const LINUXGSM_CORE = "0.2.17";

/**
 * The newest core release the catalog writes for. Its `declared.schema.json` takes dedicated mailcow
 * mail servers (`mailServer` with `runtime: "mailcow"`; core feature 103), `app.single` and
 * `security.probeRule`. Every container template is checked against it, for each of its targets.
 */
export const LATEST_CORE = "0.2.18";

/** Each copied schema, by the core release it comes from. */
const SCHEMAS = {
  [CORE_TAG]: new URL("./__fixtures__/core/declared.schema.json", import.meta.url),
  [NEXT_CORE]: new URL("./__fixtures__/core/0.2.15/declared.schema.json", import.meta.url),
  [LINUXGSM_CORE]: new URL("./__fixtures__/core/0.2.17/declared.schema.json", import.meta.url),
  [LATEST_CORE]: new URL("./__fixtures__/core/0.2.18/declared.schema.json", import.meta.url),
} as const;

/** A core release the core check has a schema for. */
export type CoreSchema = keyof typeof SCHEMAS;

const schemas = new Map<CoreSchema, z.ZodType>();

/** The core's declared app schema of release `core`, read once. */
function loadSchema(core: CoreSchema): z.ZodType {
  let schema = schemas.get(core);
  if (schema === undefined) {
    schema = fromJSONSchema(JSON.parse(readFileSync(SCHEMAS[core], "utf8")));
    schemas.set(core, schema);
  }
  return schema;
}

/**
 * Whether `declared` fits the core's declared app of release `core` (the released tag unless
 * given): every problem, each as `<field>: <message>`.
 */
export function coreCheck(
  declared: unknown,
  core: CoreSchema = CORE_TAG,
): { ok: true } | { ok: false; problems: string[] } {
  const result = loadSchema(core).safeParse(declared);
  if (result.success) return { ok: true };
  return {
    ok: false,
    problems: result.error.issues.flatMap((issue) => explain(issue, [])),
  };
}

type Issue = z.core.$ZodIssue;

/**
 * An issue as `<field>: <message>` lines. The core's schema has `oneOf` lists (services by kind),
 * whose failure alone says only "Invalid input": a form whose fixed value (such as `kind`)
 * matches explains why with its own issues; when no form's does, the field takes every form's
 * values.
 */
function explain(issue: Issue, at: readonly PropertyKey[]): string[] {
  const path = [...at, ...issue.path];
  if (issue.code !== "invalid_union" || issue.errors.length === 0) {
    const field = fieldName(path);
    return [field === "" ? issue.message : `${field}: ${issue.message}`];
  }
  const fitting = issue.errors
    .filter((branch) => !branch.some((inner) => inner.code === "invalid_value"))
    .sort((a, b) => a.length - b.length)[0];
  if (fitting !== undefined) return fitting.flatMap((inner) => explain(inner, path));
  const values = new Map<string, unknown[]>();
  for (const inner of issue.errors.flat()) {
    if (inner.code !== "invalid_value") continue;
    const field = fieldName([...path, ...inner.path]);
    values.set(field, [...(values.get(field) ?? []), ...inner.values]);
  }
  return [...values].map(
    ([field, list]) => `${field}: must be one of ${list.map((v) => JSON.stringify(v)).join(", ")}`,
  );
}
