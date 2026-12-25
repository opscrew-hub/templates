/** The catalog's consoles against the core's own list, game by game. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  CORE_RCON_COMMIT,
  CORE_RCON_GAMES,
  CORE_RCON_PROTOCOLS,
  CORE_RCON_REFUSALS,
  GAME_CONSOLES_CATALOG_FILE,
  GameConsolesSchema,
  gameConsoleOf,
  nativeRconDialect,
} from "./index";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const consoles = GameConsolesSchema.parse(
  parse(readFileSync(`${ROOT}/${GAME_CONSOLES_CATALOG_FILE}`, "utf8")),
);
/** A JSON Pointer's names. */
const names = (pointer: string) =>
  pointer
    .slice(1)
    .split("/")
    .map((name) => name.replaceAll("~1", "/").replaceAll("~0", "~"));
const name = (pointer: string | undefined) =>
  pointer === undefined ? undefined : names(pointer).at(-1);

describe("the copy of the core's RCON list", () => {
  it("names the commit it was copied from", () => {
    expect(CORE_RCON_COMMIT).toMatch(/^[0-9a-f]{40}$/);
  });

  it("has every game of the catalog once: set up, or refused with a reason", () => {
    const set = Object.keys(CORE_RCON_GAMES);
    const refused = Object.keys(CORE_RCON_REFUSALS);
    expect([...set, ...refused].sort()).toEqual(Object.keys(consoles.games).sort());
    expect(set.length).toBeGreaterThanOrEqual(49);
    for (const reason of Object.values(CORE_RCON_REFUSALS)) expect(reason).toMatch(/^\S.*[^.]$/);
  });
});

describe("each game's console in the catalog agrees with the core's list", () => {
  it.each(Object.keys(consoles.games))("%s", (shortname) => {
    const fact = gameConsoleOf(consoles, shortname);
    const core = Object.hasOwn(CORE_RCON_GAMES, shortname) ? CORE_RCON_GAMES[shortname] : undefined;
    if (core === undefined) {
      // A game with a dialect has RCON for its controls alone, outside this list.
      const verified = fact?.status === "verified";
      expect(verified).toBe(nativeRconDialect(shortname) !== undefined);
      return;
    }
    if (fact?.status !== "verified") {
      expect.fail(`the core sets up its RCON, and the catalog says ${fact?.status}`);
    }
    expect(fact.protocol).toBe(core.protocol);
    expect(fact.transport).toBe(CORE_RCON_PROTOCOLS[fact.protocol]);
    expect(fact.settings.portName !== undefined).toBe(core.port === "own");
    // The file with the password; Operation: Harsh Doorstop has its port in a second one.
    const main = core.writes.find((write) => write.password !== undefined);
    if (main?.password === undefined) return;
    const path = names(main.password);
    expect(fact.settings.file).toBe(`${main.root === "data" ? "serverfiles/" : ""}${main.file}`);
    expect(fact.settings.passwordName).toBe(path.at(-1));
    expect(fact.settings.section).toBe(path.length > 1 ? path[0] : undefined);
    expect(fact.settings.enableName).toBe(name(main.enabled?.pointer));
    if (main.port !== undefined) expect(fact.settings.portName).toBe(name(main.port));
    if (main.defaultPort !== undefined) expect(fact.defaultPort).toBe(main.defaultPort);
  });
});
