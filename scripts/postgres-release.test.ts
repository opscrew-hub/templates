import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const TEMPLATES = fileURLToPath(new URL("../templates", import.meta.url));

/** Templates that still lack the command, each with why that is known. An entry goes with its fix. */
const NOT_FIXED_YET: Record<string, string> = {
  nextcloud: "It can't start on a server; its own change fixes that.",
  "paperless-ngx": "Its image is still a blocker; the change that lifts it adds the command.",
};

interface Template {
  id: string;
  services?: { kind: string }[];
  targets?: string[];
  releaseCommand?: string;
}

const templates = readdirSync(TEMPLATES).map(
  (id) => parse(readFileSync(`${TEMPLATES}/${id}/template.yaml`, "utf8")) as Template,
);
const withPostgres = templates.filter(
  ({ services, targets }) =>
    services?.some(({ kind }) => kind === "postgres") &&
    targets?.some((target) => target === "server" || target === "portainer"),
);

// OpsCrew gives a running app a PostgreSQL login that can read and write rows but never create or
// change a table, `CREATE TABLE IF NOT EXISTS` included. Only the release command gets the login that
// can, so an app that migrates when it starts never becomes healthy. This checks only that there is a
// release command: whether the app's features work with the runtime login takes a real deploy.
describe("templates with PostgreSQL", () => {
  it("finds them", () => {
    expect(withPostgres.length).toBeGreaterThan(0);
  });

  it.each(withPostgres)("$id has a release command, or is known not to", (template) => {
    const known = NOT_FIXED_YET[template.id];
    if (template.releaseCommand === undefined) expect(known).toBeTruthy();
    else expect(known, "fixed: remove its entry").toBeUndefined();
  });

  it("knows only templates with PostgreSQL", () => {
    const ids = withPostgres.map(({ id }) => id);
    expect(ids).toEqual(expect.arrayContaining(Object.keys(NOT_FIXED_YET)));
  });
});
