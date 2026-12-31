/** The catalog's consoles against the core's own list, game by game. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { nativeRconGame } from "./game-consoles";
import {
  CORE_RCON_COMMIT,
  CORE_RCON_GAMES,
  CORE_RCON_PROTOCOLS,
  CORE_RCON_REFUSALS,
  type CoreRconGame,
  GAME_CONSOLES_CATALOG_FILE,
  GameConsolesSchema,
  gameConsoleOf,
  nativeRconDialect,
} from "./index";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const consoles = GameConsolesSchema.parse(
  parse(readFileSync(`${ROOT}/${GAME_CONSOLES_CATALOG_FILE}`, "utf8")),
);
/** A JSON Pointer's names; of an XML `property`, its own `name`, as the file's readers call it. */
const names = (pointer: string) =>
  pointer
    .slice(1)
    .replace(/property\[@name=([^\]]+)\]\/@value$/, "$1")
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
    expect(set.length).toBeGreaterThanOrEqual(83);
    for (const reason of Object.values(CORE_RCON_REFUSALS)) expect(reason).toMatch(/^\S.*[^.]$/);
  });
});

describe("a game of the list", () => {
  it("whose private port isn't the only way to its console says so: Call of Duty 4", () => {
    expect(CORE_RCON_GAMES.cod4).toMatchObject({ port: "game", alsoPublic: true });
    const both = Object.keys(CORE_RCON_GAMES).filter((name) => CORE_RCON_GAMES[name]?.alsoPublic);
    expect(both).toEqual(["cod4"]);
  });

  it("is never offered to an OpsCrew before the release that added it", () => {
    for (const [shortname, game] of Object.entries(CORE_RCON_GAMES)) {
      expect(nativeRconGame(shortname, "0.2.17"), shortname).toBeUndefined();
      expect(nativeRconGame(shortname, undefined), shortname).toBeUndefined();
      expect(nativeRconGame(shortname, game.since), shortname).toBe(game);
    }
  });

  it("that a later release added stays away from the releases before it", () => {
    const games = CORE_RCON_GAMES as Record<string, CoreRconGame>;
    const before = games.mc as CoreRconGame;
    try {
      games.mc = { ...before, since: "0.2.19" };
      expect(nativeRconGame("mc", "0.2.18")).toBeUndefined();
      expect(nativeRconGame("mc", "0.2.19")).toBe(games.mc);
    } finally {
      games.mc = before;
    }
  });
});

describe("each game's console in the catalog agrees with the core's list", () => {
  it.each(Object.keys(consoles.games))("%s", (shortname) => {
    const fact = gameConsoleOf(consoles, shortname);
    const core = Object.hasOwn(CORE_RCON_GAMES, shortname) ? CORE_RCON_GAMES[shortname] : undefined;
    if (core === undefined) {
      // A game with a dialect has RCON for its controls alone, outside this list.
      expect(fact?.status === "verified").toBe(nativeRconDialect(shortname) !== undefined);
      return;
    }
    if (fact?.status !== "verified") {
      expect.fail(`the core sets up its RCON, and the catalog says ${fact?.status}`);
    }
    expect(fact.protocol).toBe(core.protocol);
    expect(fact.transport).toBe(CORE_RCON_PROTOCOLS[fact.protocol]);
    expect(fact.zeroId).toBe(core.zeroId);
    expect(fact.tokenCommands !== undefined).toBe(core.token === true);
    expect(fact.settings === undefined).toBe(core.writes.length === 0);
    if (fact.settings === undefined) return;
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
