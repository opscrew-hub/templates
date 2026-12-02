/**
 * The core check: a generated plan fragment, merged into the core's own fixture plan, against the
 * core's published `plan.schema.json`, both copied from the tag the control plane's workflow pins
 * (`scripts/__fixtures__/core/SOURCE.md`). It proves the fragment uses the core's field names and
 * values. Cross-field rules are the core's zod, which runs when the user's Actions design and
 * provision.
 */
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { fromJSONSchema, type z } from "zod";
import type { PlanFragment } from "../schema/src/index";

/** The core's tag the copied plan and schema come from. */
export const CORE_TAG = "v0.2.13";

const CORE = new URL("./__fixtures__/core/", import.meta.url);

let core: { plan: Record<string, unknown>; schema: z.ZodType } | undefined;

/** The core's fixture plan and its schema, read once. */
function loadCore(): { plan: Record<string, unknown>; schema: z.ZodType } {
  core ??= {
    plan: parse(readFileSync(new URL("plan.yaml", CORE), "utf8")),
    schema: fromJSONSchema(JSON.parse(readFileSync(new URL("plan.schema.json", CORE), "utf8"))),
  };
  return core;
}

/**
 * The core's fixture plan with `fragment`'s sections in place of its own: a section that is an
 * object in both is merged one level deep (the fragment's `app` keeps the fixture's `name`), any
 * other replaces the fixture's. The fixture itself is never changed.
 */
export function mergeIntoCorePlan(fragment: object): Record<string, unknown> {
  const merged = structuredClone(loadCore().plan);
  for (const [section, value] of Object.entries(fragment)) {
    const base = merged[section];
    merged[section] = isObject(base) && isObject(value) ? { ...base, ...value } : value;
  }
  return merged;
}

/** Whether `fragment` fits the core's plan: every problem, each as `<field>: <message>`. */
export function coreCheck(
  fragment: PlanFragment | object,
): { ok: true } | { ok: false; problems: string[] } {
  const result = loadCore().schema.safeParse(mergeIntoCorePlan(fragment));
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

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A field as `app.env[2].name`. */
function fieldName(path: readonly PropertyKey[]): string {
  return path
    .filter((key) => typeof key !== "symbol")
    .map((key, i) =>
      typeof key === "number" ? `[${key}]` : i === 0 ? String(key) : `.${String(key)}`,
    )
    .join("");
}
