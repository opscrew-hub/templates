import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The OpsCrew dashboard refuses a catalog revision when any text in a template looks to its
 * redactor like a long opaque token (a provider's API token): 32 or more token characters with an
 * upper-case letter, a lower-case letter and a digit, and either 20 letters and digits in a row or
 * three places where lower case runs into upper case. The same rule here, over every template's
 * files, so such text fails this repository's check instead of the dashboard's refresh.
 */
const OPAQUE_TOKEN =
  /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z0-9]{20}|(?:[A-Za-z0-9_-]*?[a-z][A-Z]){3})[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g;

const TEMPLATES = join(import.meta.dirname, "..", "templates");

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

describe("text the dashboard's redactor would take for a token", () => {
  it("is in no template's files", () => {
    const found = filesUnder(TEMPLATES).flatMap((path) =>
      readFileSync(path, "utf8")
        .split(/\r?\n/)
        .flatMap((line, index) =>
          line.search(OPAQUE_TOKEN) >= 0
            ? [`${relative(TEMPLATES, path).replaceAll("\\", "/")}:${index + 1}`]
            : [],
        ),
    );
    expect(found).toEqual([]);
  });

  it("is what the rule finds: a 62-character run, but not its three parts", () => {
    // Built from pieces at run time, so this file holds no token-shaped literal.
    const upper = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const lower = upper.toLowerCase();
    const digits = "0123456789";
    expect(`alnum=${upper}${lower}${digits}`.search(OPAQUE_TOKEN)).toBeGreaterThanOrEqual(0);
    for (const part of [upper, lower, digits, "a0e02c0ec9fb57cf055219872c7ba39fed14843f"]) {
      expect(part.search(OPAQUE_TOKEN), part).toBe(-1);
    }
  });
});
