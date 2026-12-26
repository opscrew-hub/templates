import { describe, expect, it } from "vitest";
import { type CoreRconModule, coreRconSource } from "./core-rcon";

const game = (over = {}) => ({
  protocol: "source",
  port: "own" as const,
  writes: [{ root: "data" as const, file: "a.ini", format: "ini", password: "/Password" }],
  evidence: "why",
  checkedLive: false,
  ...over,
});
const core: CoreRconModule = {
  LINUXGSM_RCON_GAMES: {
    oneserver: game(),
    // A protocol, a port and a flag that today's list doesn't have.
    twothreeserver: game({ protocol: "new-one", port: "public", writes: [], token: true }),
  },
  linuxGsmRconRefusal: (script) => `${script} has none`,
  linuxGsmRconTransport: ({ protocol }) => (protocol === "source" ? "tcp" : "udp"),
};
const options = {
  commit: "a".repeat(40),
  release: "0.2.19",
  shortnames: ["one", "two-three", "x"],
};
/** The value of one exported constant in the generated text. */
const value = (text: string, name: string) => {
  const from = text.indexOf(`export const ${name}`);
  const body = text.slice(text.indexOf(" = ", from) + 3);
  return JSON.parse(body.slice(0, body.indexOf(";\n")).replace(/ as const$/, ""));
};

describe("coreRconSource", () => {
  it("copies each listed game without the core's prose, and a reason for each other one", () => {
    const text = coreRconSource(core, options);
    const { evidence: _evidence, checkedLive: _checkedLive, ...copied } = game();
    expect(value(text, "CORE_RCON_GAMES")).toEqual({
      one: { since: "0.2.19", ...copied },
      "two-three": {
        since: "0.2.19",
        ...copied,
        protocol: "new-one",
        port: "public",
        writes: [],
        token: true,
      },
    });
    expect(value(text, "CORE_RCON_REFUSALS")).toEqual({ x: "xserver has none" });
    expect(value(text, "CORE_RCON_COMMIT")).toBe(options.commit);
    expect(value(text, "CORE_RCON_PROTOCOLS")).toEqual({
      source: "tcp",
      bercon: "udp",
      "new-one": "udp",
    });
  });

  it("keeps the release an unchanged game came with, and gives a new or changed one this one", () => {
    const { evidence: _evidence, checkedLive: _checkedLive, ...entry } = game();
    const known = {
      one: { since: "0.2.18", ...entry },
      "two-three": { since: "0.2.18", ...entry },
    };
    const games = value(coreRconSource(core, { ...options, known }), "CORE_RCON_GAMES");
    expect(games.one.since).toBe("0.2.18");
    expect(games["two-three"].since).toBe("0.2.19");
  });

  it("refuses a game the consoles' file doesn't have", () => {
    expect(() => coreRconSource(core, { ...options, shortnames: ["one"] })).toThrow(
      /twothreeserver.*add them there first/,
    );
  });
});
