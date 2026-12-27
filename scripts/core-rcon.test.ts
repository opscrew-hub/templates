import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { CORE_RCON_DIALECTS } from "../schema/src/core-rcon-dialects";
import type { CoreRconDialect } from "../schema/src/game-consoles";
import { GameControlCatalogSchema } from "../schema/src/game-controls";
import {
  besideContracts,
  type CoreRconModule,
  controlOf,
  coreDialectsSource,
  coreRconSource,
  dialectsModule,
} from "./core-rcon";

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

const { descriptors } = GameControlCatalogSchema.parse(
  parse(readFileSync(new URL("../catalog/game-controls.yaml", import.meta.url), "utf8")),
);
const dialects = Object.entries(CORE_RCON_DIALECTS as Record<string, CoreRconDialect>);
const handlers = [
  ...new Set(dialects.flatMap(([, { controls }]) => controls.map(({ handler }) => handler))),
];

describe("the copy of the core's dialects", () => {
  it.each(dialects)(
    "%s: each control's descriptor takes exactly what the core does",
    (_id, own) => {
      expect(own.controls.length).toBeGreaterThan(0);
      for (const { id, handler, params } of own.controls) {
        expect(controlOf(handler, params, descriptors, handlers), handler).toBe(id);
      }
    },
  );

  it("uses every shared control, so none is left for a game that has it no more", () => {
    const used = new Set(dialects.flatMap(([, { controls }]) => controls.map(({ id }) => id)));
    expect(descriptors.map(({ id }) => id).filter((id) => !used.has(id))).toEqual([]);
  });

  it("finds a control whose limits, inputs or name differ to be another one", () => {
    const own = CORE_RCON_DIALECTS["arma-reforger"].controls.find(
      ({ handler }) => handler === "players.ban",
    );
    const params = own?.params as CoreRconDialect["controls"][number]["params"];
    const find = (handler: string, given: typeof params) =>
      controlOf(handler, given, descriptors, handlers);
    expect(find("players.ban", params)).toBe("players.ban");
    const { durationSeconds, ...others } = params;
    expect(find("players.ban", others)).toBeUndefined();
    expect(find("players.ban-permanent", params)).toBeUndefined();
    const longer = { ...durationSeconds, max: 31_536_001 } as typeof durationSeconds;
    expect(find("players.ban", { ...others, durationSeconds: longer } as typeof params)).toBe(
      undefined,
    );
  });
});

describe("besideContracts", () => {
  it("takes the core's lists from the file fetched beside it", () => {
    const source = 'import {\n  A,\n} from "@opscrew/contracts";\nexport { A };\n';
    expect(besideContracts(source)).toBe(
      'import {\n  A,\n} from "./contracts.ts";\nexport { A };\n',
    );
  });

  it("refuses an import that nothing fetches", () => {
    expect(() => besideContracts('import { z } from "zod";\n')).toThrow(/imports zod now/);
  });
});

describe("dialectsModule", () => {
  const source = `import { z } from "zod";
const UNUSED = z.string();
/** A slot; */
const SLOT = { type: "integer", min: 0, max: 63 } as const;
const PLAYER = { playerId: SLOT } as const;
export const GAME_RCON_DIALECTS = {
  one: { protocol: "source", handlers: { "players.kick": { params: { ...PLAYER } } } },
} as const satisfies Readonly<Record<string, GameRconDialect>>;
export type Id = keyof typeof GAME_RCON_DIALECTS;
`;

  it("keeps the table and what it is made of, in order, and nothing else", () => {
    const text = dialectsModule(source);
    expect(text).not.toMatch(/zod|UNUSED|satisfies|type Id/);
    expect(text.indexOf("const SLOT")).toBeLessThan(text.indexOf("const PLAYER"));
    expect(text.indexOf("const PLAYER")).toBeLessThan(text.indexOf("const GAME_RCON_DIALECTS"));
  });

  it("refuses a file without the table", () => {
    expect(() => dialectsModule("const A = 1;\n")).toThrow(/has no GAME_RCON_DIALECTS/);
  });
});

describe("coreDialectsSource", () => {
  const slot = { type: "integer", min: 0, max: 5 } as const;
  const about = { commit: "a".repeat(40), release: "0.2.19", shortnames: ["one", "two-three"] };
  const dialect = (handler: string, params = {}) => ({
    protocol: "source",
    docker: true,
    nativeServerScripts: ["twothreeserver"],
    handlers: { [handler]: { params } },
  });

  it("names each control's descriptor and each game as LinuxGSM's short name", () => {
    const text = coreDialectsSource({ x: dialect("players.list") }, { ...about, descriptors });
    expect(text).toMatch(/"id": "players.list"/);
    expect(text).toMatch(/"nativeGames": \[\s*"two-three"\s*\]/);
    expect(text).toMatch(/"since": "0.2.19"/);
  });

  it("keeps the release an unchanged dialect came with", () => {
    const known = {
      x: {
        since: "0.2.18",
        protocol: "source",
        docker: true,
        nativeGames: ["two-three"],
        controls: [{ id: "players.list", handler: "players.list", params: {} }],
      },
    };
    const since = (handler: string, core = known) =>
      /"since": "(.*?)"/.exec(
        coreDialectsSource({ x: dialect(handler) }, { ...about, descriptors, known: core }),
      )?.[1];
    expect(since("players.list")).toBe("0.2.18");
    expect(since("players.list", { x: { ...known.x, docker: false } })).toBe("0.2.19");
  });

  it("stops at a control or a game the catalog lacks, and names each", () => {
    const core = {
      x: dialect("players.list", { slot }),
      y: { ...dialect("players.list"), nativeServerScripts: ["fourserver"] },
    };
    expect(() => coreDialectsSource(core, { ...about, descriptors })).toThrow(
      /players\.list of x in catalog\/game-controls\.yaml.*"max":5[\s\S]*fourserver of y/,
    );
  });
});
