import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const TEMPLATES = fileURLToPath(new URL("../templates", import.meta.url));

/**
 * Templates with PostgreSQL that need no release command, each with why: the app must run without
 * ever creating or changing a table.
 */
const NO_RELEASE_COMMAND: Record<string, string> = {
  nextcloud: "Broken this way on a server today; its move to MariaDB is a change of its own.",
  "paperless-ngx": "Can't be deployed yet; the change that makes it deployable adds the command.",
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
    services?.some(({ kind }) => kind === "postgres") && targets?.includes("server"),
);

// OpsCrew gives a running app a PostgreSQL login that can read and write rows but never create or
// change a table, `CREATE TABLE IF NOT EXISTS` included. Only the release command gets the login that
// can, so an app that migrates when it starts never becomes healthy.
describe("templates with PostgreSQL", () => {
  it("finds them", () => {
    expect(withPostgres.length).toBeGreaterThan(0);
  });

  it.each(withPostgres)("$id migrates in a release command, or says why not", (template) => {
    expect(template.releaseCommand ?? NO_RELEASE_COMMAND[template.id]).toBeTruthy();
  });
});
