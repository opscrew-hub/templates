import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { readTree } from "../../scripts/read-tree";
import {
  type CatalogEntry,
  consoleGameOf,
  declaredApp,
  GAME_CONSOLES_CATALOG_FILE,
  type GameConsoles,
  GameConsolesSchema,
  gameConsoleOf,
  gameRconSupport,
  generate,
  inputsSchemaFor,
  validateCatalog,
} from "./index";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const NEXT = "0.2.18";
const read = (path: string) => readFileSync(`${ROOT}/${path}`, "utf8");

const RAW = parse(read(GAME_CONSOLES_CATALOG_FILE));
let files: Map<string, Uint8Array>;
let entries: Map<string, CatalogEntry>;
let consoles: GameConsoles;

beforeAll(async () => {
  files = await readTree(ROOT, ["catalog.yaml", "catalog", "templates"]);
  const result = validateCatalog(files, { requireGameConsolesCatalog: true });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  if (result.gameConsoles === undefined) throw new Error("the catalog has the consoles' file");
  consoles = result.gameConsoles;
  entries = new Map(result.templates.map((entry) => [entry.template.id, entry]));
}, 60_000);

function entry(id: string): CatalogEntry {
  const found = entries.get(id);
  if (found === undefined) throw new Error(`templates/${id} is valid`);
  return found;
}
const support = (id: string, shortname?: string, coreVersion: string | undefined = NEXT) =>
  gameRconSupport(consoles, entry(id).template, {
    ...(shortname !== undefined && { shortname }),
    coreVersion,
  });
const LGSM = "linuxgsm-game-server";

describe("the catalog's consoles", () => {
  it("cover the LinuxGSM release the templates are generated from", () => {
    expect(read("overlays/games/LINUXGSM.md")).toContain(`Tag: \`${consoles.linuxgsm}\``);
  });

  it("classify every game template, each game with a reason or a verified protocol", () => {
    const games = [...entries.values()].filter(
      ({ template }) => template.category === "game" && template.id !== LGSM,
    );
    expect(games.length).toBeGreaterThan(10);
    for (const { template } of games) {
      expect(consoleGameOf(consoles, template), template.id).toBeDefined();
    }
    for (const name of Object.keys(consoles.games)) {
      const fact = gameConsoleOf(consoles, name);
      if (fact?.status === "verified") expect(fact.settings.file, name).not.toBe("");
      else expect(fact?.reason, name).toBeTruthy();
    }
  });

  it("agree with the overlays' `rconSupported`", () => {
    for (const file of readdirSync(`${ROOT}/overlays/games`)) {
      if (!file.endsWith(".yaml")) continue;
      const name = file.slice(0, -".yaml".length);
      const { rconSupported } = parse(read(`overlays/games/${file}`));
      const status = gameConsoleOf(consoles, name)?.status;
      expect(rconSupported.value ? status !== "none" : status !== "verified", name).toBe(true);
    }
  });

  it("give a game its profile with its own overrides", () => {
    expect(gameConsoleOf(consoles, "css")).toMatchObject({
      status: "verified",
      protocol: "source",
      transport: "tcp",
      settings: { file: "serverfiles/cstrike/cfg/cssserver.cfg", passwordName: "rcon_password" },
    });
    expect(gameConsoleOf(consoles, "armar")).toMatchObject({
      protocol: "bercon",
      transport: "udp",
      dialect: "arma-reforger",
      repliesConfirmed: false,
    });
    expect(gameConsoleOf(consoles, "rust")).toMatchObject({ status: "unsupported" });
    expect(gameConsoleOf(consoles, "constructor")).toBeUndefined();
  });
});

describe("what public server code and official docs settled", () => {
  it.each([
    ["eco", { status: "verified", protocol: "source", defaultPort: 3002 }],
    ["cod4", { status: "verified", protocol: "source", repliesConfirmed: false }],
    ["cs", { status: "unsupported", reason: expect.stringMatching(/challenge/) }],
    ["jk2", { status: "unsupported" }],
    ["jk3", { status: "unsupported" }],
    ["pc2", { status: "unsupported" }],
    ["cs2", { status: "unknown" }],
    ["ark", { status: "unknown" }],
  ])("has %s", (name, fact) => {
    expect(gameConsoleOf(consoles, name)).toMatchObject(fact);
  });
});

describe("the consoles' schema", () => {
  // biome-ignore lint/suspicious/noExplicitAny: tests change the parsed YAML freely.
  const problems = (change: (raw: any) => void): string[] => {
    const raw = structuredClone(RAW);
    change(raw);
    const result = GameConsolesSchema.safeParse(raw);
    return (result.error?.issues ?? []).map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  };

  it("takes a new compatible game as metadata only", () => {
    expect(
      problems((raw) => {
        raw.games.newgame = { profile: "source-engine", file: "serverfiles/new/cfg/server.cfg" };
      }),
    ).toEqual([]);
  });

  it.each<[string, (raw: typeof RAW) => void, RegExp]>([
    [
      "a verified game that cites only LinuxGSM",
      (raw) => {
        raw.games.css.source = ["lgsm-config"];
      },
      /^games\.css\.source: cites only LinuxGSM/,
    ],
    [
      "a verified game without its settings' file",
      (raw) => {
        delete raw.games.css.file;
      },
      /^games\.css\.file: is needed/,
    ],
    [
      "a port on a game that isn't verified",
      (raw) => {
        raw.games.rust.defaultPort = 28016;
      },
      /^games\.rust\.defaultPort: is only for a game with a verified protocol/,
    ],
    [
      "an unsupported game without evidence",
      (raw) => {
        delete raw.profiles["web-rcon"].source;
        delete raw.games.rust.source;
      },
      /^games\.rust\.source: is needed/,
    ],
    [
      "another game with Arma Reforger's dialect",
      (raw) => {
        raw.games.arma3.profile = "arma-reforger";
      },
      /^games\.arma3\.profile: has the dialect of `armar` alone/,
    ],
    [
      "a dialect over the wrong protocol",
      (raw) => {
        raw.profiles["arma-reforger"].protocol = "source";
      },
      /^profiles\.arma-reforger\.dialect: speaks `bercon`, not `source`/,
    ],
    [
      "a profile that isn't there",
      (raw) => {
        raw.games.css.profile = "nowhere";
      },
      /^games\.css\.profile: is `nowhere`/,
    ],
    [
      "an unused profile",
      (raw) => {
        raw.profiles.spare = { status: "unknown", reason: "Nobody uses it." };
      },
      /^profiles\.spare: is used by no game/,
    ],
    [
      "an uncited source",
      (raw) => {
        raw.sources.spare = { url: "https://example.com", says: "x" };
      },
      /^sources\.spare: is cited by nothing/,
    ],
    [
      "a protocol the agent doesn't speak",
      (raw) => {
        raw.profiles.squad.protocol = "telnet";
      },
      /^profiles\.squad\.protocol: /,
    ],
    [
      "a template of an unlisted game",
      (raw) => {
        raw.templates["game-new"] = "nowhere";
      },
      /^templates\.game-new: is for `nowhere`/,
    ],
  ])("refuses %s", (_what, change, message) => {
    expect(problems(change)).toContainEqual(expect.stringMatching(message));
  });
});

describe("a catalog and its consoles", () => {
  const withConsoles = (change: (raw: typeof RAW) => void) => {
    const raw = structuredClone(RAW);
    change(raw);
    const tree = new Map(files);
    tree.set(GAME_CONSOLES_CATALOG_FILE, new TextEncoder().encode(stringify(raw)));
    const result = validateCatalog(tree);
    return result.ok ? [] : result.problems;
  };

  it("stays valid without the file, as an older catalog is", () => {
    const tree = new Map(files);
    tree.delete(GAME_CONSOLES_CATALOG_FILE);
    const result = validateCatalog(tree);
    expect(result.ok).toBe(true);
    expect(result).not.toHaveProperty("gameConsoles");
    expect(validateCatalog(tree, { requireGameConsolesCatalog: true }).ok).toBe(false);
  });

  it("is refused for a game template nobody classified", () => {
    const problems = withConsoles((raw) => {
      delete raw.templates["game-minecraft-fabric"];
    });
    expect(problems).toEqual([
      {
        path: "templates/game-minecraft-fabric/template.yaml",
        message: expect.stringMatching(/doesn't classify/),
      },
    ]);
  });

  it("is refused for `console: rcon` on a game not verified to speak Source RCON", () => {
    for (const [game, says] of [
      ["rust", "`rust` as unsupported"],
      ["armar", "`armar` as speaking `bercon`"],
    ] as const) {
      const problems = withConsoles((raw) => {
        raw.templates["game-minecraft-fabric"] = game;
      });
      expect(problems.map((problem) => problem.message)).toEqual([expect.stringContaining(says)]);
    }
  });
});

describe("gameRconSupport", () => {
  it("offers Arma Reforger's controls from 0.2.18, not recommended before its live check", () => {
    expect(support(LGSM, "armar")).toEqual({
      use: "controls",
      recommended: false,
      reason: expect.stringMatching(/not been checked on a live server/),
    });
    expect(support(LGSM, "armar", "0.2.17")).toMatchObject({ use: "none", needsCore: "0.2.18" });
  });

  it("recommends RCON where the template sets it up and replies are confirmed", () => {
    expect(support("game-minecraft-fabric")).toMatchObject({ use: "console", recommended: true });
    expect(support("game-minecraft-fabric", undefined, "0.2.14")).toMatchObject({
      use: "none",
      needsCore: "0.2.15",
    });
  });

  it("offers nothing where the runtime or the protocol isn't supported, and says why", () => {
    expect(support(LGSM, "css").reason).toMatch(/without Docker yet/);
    expect(support("game-mc").reason).toMatch(/doesn't set up RCON/);
    expect(support(LGSM, "rust").reason).toMatch(/WebSocket/);
    expect(support(LGSM, "nosuchgame").reason).toMatch(/Nobody has checked/);
    for (const [id, name] of [
      [LGSM, "css"],
      ["game-mc", undefined],
      [LGSM, "rust"],
      [LGSM, "ark"],
      [LGSM, "nosuchgame"],
    ] as const) {
      expect(support(id, name)).toMatchObject({ use: "none", recommended: false });
    }
  });
});

describe("the plan's agent RCON on bare metal", () => {
  const inputs = (shortname: string, lgsm: Record<string, unknown> = {}, extra = {}) => ({
    settings: {
      "agent-gamesrv-url": "https://dashboard.example.com/m/gamesrv",
      "agent-server-id": "00000000-0000-4000-8000-000000000000",
    },
    linuxgsm: {
      shortname,
      ports: [{ port: 2001, protocol: "udp", purpose: "Game traffic." }],
      ...lgsm,
    },
    ...extra,
  });
  const run = (given: unknown, coreVersion: string | undefined = NEXT) => {
    const result = generate(entry(LGSM).template, entry(LGSM).files, given, {
      commit: COMMIT,
      ...(coreVersion !== undefined && { coreVersion }),
    });
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    return result.generation;
  };
  const refusedAt = (given: unknown) =>
    inputsSchemaFor(entry(LGSM).template)
      .safeParse(given)
      .error?.issues.map((issue) => issue.path.join("."));

  it("names Arma Reforger's private port and password, and publishes neither", () => {
    const generation = run(inputs("armar", { rconPort: 19999 }));
    expect(generation.gameAgent).toEqual({
      rcon: {
        protocol: "bercon",
        dialect: "arma-reforger",
        port: 19999,
        passwordVar: "RCON_PASSWORD",
      },
    });
    expect(generation.generatedSecrets).toContain("RCON_PASSWORD");
    expect(declaredApp(generation.declared).game).toMatchObject({ console: "linuxgsm" });
    expect(declaredApp(generation.declared).game).not.toHaveProperty("rcon");
    expect(declaredApp(generation.declared).app.publicPorts?.map((p) => p.port)).toEqual([2001]);
    expect(generation.requirements.ports?.map((p) => p.port)).toEqual([2001]);
  });

  it("writes none without the owner's port or below core 0.2.18", () => {
    for (const generation of [
      run(inputs("armar")),
      run(inputs("armar", { rconPort: 19999 }), "0.2.17"),
    ]) {
      expect(generation).not.toHaveProperty("gameAgent");
      expect(generation.generatedSecrets).not.toContain("RCON_PASSWORD");
    }
  });

  it("refuses `console: rcon` from core 0.2.18, which no longer takes it on bare metal", () => {
    const { template, files: starter } = entry(LGSM);
    const byDefault = { ...template, game: { console: "rcon" as const } };
    const rcon = inputs("mc", { console: "rcon", rconPort: 25575 });
    const generated = (t: typeof template, given: unknown, coreVersion: string) =>
      generate(t, starter, given, { commit: COMMIT, coreVersion });
    const refused = {
      ok: false,
      problems: [
        {
          path: "linuxgsm.console",
          message: expect.stringMatching(/set `console: "linuxgsm"`.*remove `rconPort`.*Reforger/),
        },
      ],
    };
    expect(generated(template, rcon, "0.2.17").ok).toBe(true);
    expect(generated(template, rcon, NEXT)).toEqual(refused);
    const defaulted = inputs("mc", { rconPort: 25575 });
    expect(generated(byDefault, defaulted, "0.2.17").ok).toBe(true);
    expect(generated(byDefault, defaulted, NEXT)).toEqual(refused);
    // The message's fix works, on the same template.
    expect(generated(byDefault, inputs("mc", { console: "linuxgsm" }), NEXT).ok).toBe(true);
  });

  it("keeps old Source RCON inputs valid whose TCP port is the UDP query's number", () => {
    const old = inputs("rust", { console: "rcon", rconPort: 28017 }, { queryPort: 28017 });
    expect(refusedAt(old)).toBeUndefined();
    expect(declaredApp(run(old, "0.2.17").declared).game).toMatchObject({ rcon: { port: 28017 } });
  });

  it("never suggests `console: rcon`, which 0.2.18 refuses", () => {
    const message = inputsSchemaFor(entry(LGSM).template).safeParse(
      inputs("css", { rconPort: 27015 }),
    ).error?.issues[0]?.message;
    expect(message).toMatch(/remove `rconPort`/);
    expect(message).not.toMatch(/console: "rcon"/);
  });

  it("refuses the port for another game, and one the server already uses", () => {
    expect(refusedAt(inputs("css", { rconPort: 27015 }))).toEqual(["linuxgsm.rconPort"]);
    expect(refusedAt(inputs("armar", { rconPort: 17777 }, { queryPort: 17777 }))).toEqual([
      "linuxgsm.rconPort",
    ]);
    expect(refusedAt(inputs("armar", { rconPort: 19999 }))).toBeUndefined();
    const onPublicPort = generate(
      entry(LGSM).template,
      entry(LGSM).files,
      inputs("armar", { rconPort: 2001 }),
      { commit: COMMIT, coreVersion: NEXT },
    );
    expect(onPublicPort.ok).toBe(false);
  });
});
