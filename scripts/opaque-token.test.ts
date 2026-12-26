import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  GAME_CONSOLES_CATALOG_FILE,
  GAME_CONTROLS_CATALOG_FILE,
  GAME_SETTINGS_CATALOG_FILE,
} from "../schema/src/index";

/**
 * The OpsCrew dashboard refuses a whole catalog revision, and goes on serving the one before, when
 * any text in it looks to its redactor like a credential. The redactor's shapes are repeated here
 * over the catalog's files, so such text fails this repository's check instead of the dashboard's
 * refresh.
 *
 * Mind `Bearer` and a word of 8 or more characters after it, in any case and also on the next line:
 * a rule or a variable called `bearer` is enough.
 */
const SHAPES: Record<string, RegExp> = {
  "a private key": /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  "a GitHub token": /\bgh[opsur]_[A-Za-z0-9]{20,}/g,
  "a GitHub fine-grained token": /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  "a bearer token": /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  "an age key": /\bAGE-SECRET-KEY-1[0-9A-Z]{20,}/g,
  "an Anthropic key": /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
  "a Paddle key": /\bpdl_[A-Za-z0-9_]{20,}/g,
  "a Resend key": /\bre_[A-Za-z0-9]{6,}_[A-Za-z0-9]{10,}/g,
  "a webhook secret": /\bwhsec_[A-Za-z0-9+/=]{10,}/g,
  "a DigitalOcean token": /\bdo[opr]_v1_[a-f0-9]{64}\b/g,
  "an OpsCrew agent's token": /\bopscrew_(?:game_)?agent_[A-Za-z0-9_-]{20,}/g,
  "an OpsCrew DNS token": /\bdnssrv_(?:cli|acme)_[0-9a-f-]{36}_[0-9a-f]{16,}/gi,
  "a Slack webhook": /https:\/\/hooks\.slack\.com\/services\/[^\s"']+/g,
  "a Discord webhook": /https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/[^\s"']+/g,
  // 32 or more token characters with an upper-case letter, a lower-case letter and a digit, and
  // either 20 letters and digits in a row or three places where lower case runs into upper case.
  "a long opaque token":
    /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z0-9]{20}|(?:[A-Za-z0-9_-]*?[a-z][A-Z]){3})[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g,
};

/** Each place in `text` that looks like a credential: its line and what it looks like. */
function credentials(text: string): string[] {
  return Object.entries(SHAPES).flatMap(([name, shape]) =>
    [...text.matchAll(shape)].map(
      ({ index }) => `${text.slice(0, index).split("\n").length}: ${name}`,
    ),
  );
}

const ROOT = join(import.meta.dirname, "..");

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** Every file of the templates, and the catalog's own. */
const FILES = [
  ...filesUnder(join(ROOT, "templates")),
  ...[
    "catalog.yaml",
    GAME_CONSOLES_CATALOG_FILE,
    GAME_CONTROLS_CATALOG_FILE,
    GAME_SETTINGS_CATALOG_FILE,
  ].map((name) => join(ROOT, name)),
];

describe("text the dashboard's redactor would take for a credential", () => {
  it("is in none of the catalog's files", () => {
    const found = FILES.flatMap((path) =>
      credentials(readFileSync(path, "utf8")).map(
        (place) => `${relative(ROOT, path).replaceAll("\\", "/")}:${place}`,
      ),
    );
    expect(found).toEqual([]);
  });

  it("is what the rules find: a 62-character run, but not its three parts", () => {
    // Built from pieces at run time, so this file holds no token-shaped literal.
    const upper = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const lower = upper.toLowerCase();
    const digits = "0123456789";
    expect(credentials(`alnum=${upper}${lower}${digits}`)).toEqual(["1: a long opaque token"]);
    for (const part of [upper, lower, digits, "a0e02c0ec9fb57cf055219872c7ba39fed14843f"]) {
      expect(credentials(part), part).toEqual([]);
    }
  });

  it("is a rule named after the scheme, but not the scheme with a short word after it", () => {
    const scheme = "bearer";
    expect(credentials(`\n\tacl ${scheme} req.fhdr(authorization)`)).toEqual(["2: a bearer token"]);
    expect(credentials(`unless health or ${scheme}\n\tright_key`)).toEqual(["1: a bearer token"]);
    expect(credentials(`Authorization: ${scheme} <key>, a ${scheme} token`)).toEqual([]);
  });
});
