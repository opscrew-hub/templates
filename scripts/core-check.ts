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
 * The core's revision the copied schema comes from: its `main` at a commit, until a release tag
 * carries `declared.schema.json`.
 */
export const CORE_TAG = "main at 352955a7ba18";

const SCHEMA = new URL("./__fixtures__/core/declared.schema.json", import.meta.url);

let schema: z.ZodType | undefined;

/** The core's declared app schema, read once. */
function loadSchema(): z.ZodType {
  schema ??= fromJSONSchema(JSON.parse(readFileSync(SCHEMA, "utf8")));
  return schema;
}

/** Whether `declared` fits the core's declared app: every problem, each as `<field>: <message>`. */
export function coreCheck(declared: unknown): { ok: true } | { ok: false; problems: string[] } {
  const result = loadSchema().safeParse(declared);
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
