import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { readTree } from "../../scripts/read-tree";
import {
  CAPABILITY_MIN_CONFIRMATION,
  type CatalogEntry,
  CORE_RCON_DIALECTS,
  CORE_RCON_GAMES,
  CORE_RCON_REFUSALS,
  type CoreRconDialect,
  consoleGameOf,
  declaredApp,
  GAME_CONSOLES_CATALOG_FILE,
  GAME_RCON_DIALECTS,
  type GameConsoles,
  GameConsolesSchema,
  GameControlCatalogSchema,
  gameConsoleOf,
  gameControlContextFor,
  gameHasZeroId,
  gameRconSupport,
  generate,
  inputsSchemaFor,
  nativeRconDialect,
  resolveGameControls,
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
      if (fact?.status === "verified") expect(fact.settings?.file, name).not.toBe("");
      else expect(fact?.reason, name).toBeTruthy();
    }
  });

  it("agree with the overlays' `rconSupported`", () => {
    for (const file of readdirSync(`${ROOT}/overlays/games`)) {
      if (!file.endsWith(".yaml")) continue;
      const name = file.slice(0, -".yaml".length);
      const { rconSupported } = parse(read(`overlays/games/${file}`));
      const fact = gameConsoleOf(consoles, name);
      const status = fact?.status;
      // The overlays' flag is about RCON by name: 7 Days to Die's console is telnet.
      const named = status === "verified" && fact?.protocol !== "telnet";
      expect(rconSupported.value ? status !== "none" : !named, name).toBe(true);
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
    expect(gameConsoleOf(consoles, "ql")).toMatchObject({ status: "unsupported" });
    // The game makes its console's token itself, so there are no settings to name.
    expect(gameConsoleOf(consoles, "sf")).not.toHaveProperty("settings");
    expect(gameConsoleOf(consoles, "constructor")).toBeUndefined();
    // tModLoader's template has Terraria's entry, and most games have no answer to hide.
    const template = { id: "game-tmodloader", runtime: undefined };
    expect(gameConsoleOf(consoles, consoleGameOf(consoles, template) ?? "")).toMatchObject({
      hiddenAnswers: expect.arrayContaining(["password", "密码"]),
    });
    expect(gameConsoleOf(consoles, "mc")).not.toHaveProperty("hiddenAnswers");
    // A game's own list stands in place of the one its profile's games share.
    const { css } = consoles.games;
    if (css === undefined) throw new Error("css is in the catalog");
    const games = { ...consoles.games, css: { ...css, hiddenAnswers: ["status"] } };
    expect(gameConsoleOf({ ...consoles, games }, "css")).toMatchObject({
      hiddenAnswers: ["status"],
    });
  });
});

describe("what public server code and official docs settled", () => {
  const SETTLED: [string, object][] = [
    ["eco", { status: "verified", protocol: "source", defaultPort: 3002 }],
    ["cod4", { status: "verified", protocol: "source", repliesConfirmed: false }],
    ["cs", { status: "verified", protocol: "goldsrc", transport: "udp" }],
    ["cswon", { reason: expect.stringMatching(/No source confirms/) }],
    ["jk2", { status: "verified", protocol: "quake" }],
    [
      "cod2",
      { protocol: "quake", settings: expect.objectContaining({ passwordName: "rcon_password" }) },
    ],
    ["qw", { protocol: "quakeworld" }],
    ["xnt", { protocol: "darkplaces" }],
    [
      "rust",
      {
        protocol: "webrcon",
        transport: "tcp",
        defaultPort: 28016,
        repliesConfirmed: false,
        reason: expect.stringMatching(/no answer to a command it doesn't know/),
        hiddenAnswers: ["rcon.password"],
      },
    ],
    [
      "sdtd",
      {
        protocol: "telnet",
        defaultPort: 8081,
        repliesConfirmed: true,
        hiddenAnswers: ["webtokens"],
      },
    ],
    ["fivem", { hiddenAnswers: expect.arrayContaining(["sv_licensekeytoken", "vstr"]) }],
    ["sf", { protocol: "satisfactory", transport: "tcp" }],
    ["pc2", { status: "unsupported" }],
    ["pw", { status: "verified", protocol: "source", repliesConfirmed: true }],
    ...["mh", "squad44", "sb", "av", "hz", "ohd"].map((name): [string, object] => [
      name,
      { status: "verified", protocol: "source", repliesConfirmed: false },
    ]),
    [
      "ark",
      { protocol: "source", repliesConfirmed: true, reason: expect.stringMatching(/admins/) },
    ],
    ["pw", { reason: expect.stringMatching(/deprecated/) }],
    [
      "cs2",
      {
        repliesConfirmed: true,
        hiddenAnswers: expect.arrayContaining(["rcon_password", "sv_password", "find"]),
      },
    ],
    ["pz", { protocol: "source", repliesConfirmed: true }],
    [
      "terraria",
      {
        status: "none",
        // English's (six languages), German's, French's, Russian's, both Chinese scripts', Korean's.
        hiddenAnswers: ["password", "passwort", "mot de passe", "пароль", "密码", "密碼", "암호"],
      },
    ],
    ...["mc", "pmc"].map((name): [string, object] => [name, { colorCodes: "section" }]),
    ...["cs2", "css", "gmod"].map((name): [string, object] => [
      name,
      {
        commandSeparator: ";",
        hiddenAnswers: expect.arrayContaining(["rcon_password", "sv_password", "cvarlist"]),
      },
    ]),
    ["hz", { zeroId: true }],
    ["ce", { zeroId: true }],
    ["eco", { repliesConfirmed: false }],
    ["rw", { status: "unknown" }],
  ];
  it.each(SETTLED)("has %s", (name, fact) => {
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

  it("takes the commands whose answers aren't shown by their words, in any script", () => {
    const hidden = (...words: string[]) =>
      problems((raw) => {
        raw.games.vh.hiddenAnswers = words;
      });
    expect(
      hidden("one", "one_word", "three short words", "\u043f\u0430\u0440\u043e\u043b\u044c"),
    ).toEqual([]);
    expect(hidden()).toHaveLength(1);
    for (const words of [
      "Upper",
      "two  spaces",
      " before",
      "after ",
      "a;b",
      '"quoted"',
      "e\u0301",
    ]) {
      expect(hidden(words), words).toHaveLength(1);
    }
    expect(hidden("twice", "twice")).toHaveLength(1);
  });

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
        raw.games.ql.defaultPort = 28960;
      },
      /^games\.ql\.defaultPort: is only for a game with a verified protocol/,
    ],
    [
      "an unsupported game without evidence",
      (raw) => {
        delete raw.profiles["zmq-rcon"].source;
        delete raw.games.ql.source;
      },
      /^games\.ql\.source: is needed/,
    ],
    [
      "a protocol other than the one the core's controls over the game speak",
      (raw) => {
        raw.profiles["arma-reforger"].protocol = "source";
      },
      /^games\.armar\.profile: speaks `source`, but OpsCrew's controls .* speak `bercon`/,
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
        raw.profiles.squad.protocol = "zeromq";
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
      ["ql", "`ql` as unsupported"],
      ["rust", "`rust` as speaking `webrcon`"],
      ["armar", "`armar` as speaking `bercon`"],
    ] as const) {
      const problems = withConsoles((raw) => {
        raw.templates["game-minecraft-fabric"] = game;
      });
      expect(problems.map((problem) => problem.message)).toEqual([expect.stringContaining(says)]);
    }
  });

  it("is refused unless `zeroId` is on exactly the games whose answers carry no command's id", () => {
    const withRcon = (id: string, change: (rcon: Record<string, unknown>) => void) => {
      const path = `templates/${id}/template.yaml`;
      const template = parse(read(path));
      change(template.game.rcon);
      const tree = new Map(files);
      tree.set(path, new TextEncoder().encode(stringify(template)));
      const result = validateCatalog(tree);
      return result.ok ? [] : result.problems.filter((problem) => problem.path === path);
    };
    const problem = (path: string, message: RegExp) => [
      { path, message: expect.stringMatching(message) },
    ];
    expect(withRcon("game-pw", () => {})).toEqual([]);
    expect(
      withRcon("game-pw", (rcon) => {
        delete rcon.zeroId;
      }),
    ).toEqual(
      problem("templates/game-pw/template.yaml", /^game\.rcon\.zeroId: must be `true`: `pw`/),
    );
    expect(
      withRcon("game-ark", (rcon) => {
        rcon.zeroId = true;
      }),
    ).toEqual(problem("templates/game-ark/template.yaml", /^game\.rcon\.zeroId: isn't for `ark`/));
    expect(["ark", "ce", "constructor", "hz", "pw", "vh"].filter(gameHasZeroId)).toEqual([
      "ce",
      "hz",
      "pw",
    ]);
  });
});

describe("gameRconSupport", () => {
  it("offers Arma Reforger's controls from 0.2.18, not recommended before its live check", () => {
    expect(support(LGSM, "armar")).toEqual({
      use: "controls",
      recommended: false,
      reason: expect.stringMatching(/not been checked on a live server/),
      controls: GAME_RCON_DIALECTS["arma-reforger"].controls,
    });
    expect(support(LGSM, "armar", "0.2.17")).toMatchObject({ use: "none", needsCore: "0.2.18" });
  });

  it("names each game's own controls beside its console, and none for a game without them", () => {
    for (const [id, { nativeGames, controls }] of Object.entries(GAME_RCON_DIALECTS)) {
      expect(nativeGames.length, id).toBeGreaterThan(0);
      for (const name of nativeGames) {
        expect(support(LGSM, name).controls, name).toEqual(controls);
        expect(support(LGSM, name, "0.2.17"), name).not.toHaveProperty("controls");
      }
    }
    expect(support(LGSM, "bb2")).not.toHaveProperty("controls");
    // In Docker only where the template sets RCON up, and from the release that has them.
    const { controls } = GAME_RCON_DIALECTS["minecraft-java"];
    expect(support("game-minecraft-fabric").controls).toEqual(controls);
    expect(support("game-minecraft-fabric", undefined, "0.2.17")).toEqual({
      use: "console",
      recommended: true,
      reason: expect.any(String),
    });
    expect(support("game-mc")).not.toHaveProperty("controls");
  });

  it("recommends RCON where the template sets it up and replies are confirmed", () => {
    expect(support("game-minecraft-fabric")).toMatchObject({ use: "console", recommended: true });
    expect(support("game-minecraft-fabric", undefined, "0.2.14")).toMatchObject({
      use: "none",
      needsCore: "0.2.15",
    });
  });

  it("recommends it on a LinuxGSM image whose commands go over RCON, for commands alone", () => {
    expect(support("game-mc")).toEqual({
      use: "console",
      recommended: true,
      reason: "Commands go over the game's private RCON, and the game confirms each one.",
    });
    expect(support("game-mc", undefined, "0.2.17")).toMatchObject({
      use: "none",
      needsCore: "0.2.18",
    });
  });

  it("says that it is OpsCrew that opens FiveM's console, and that the internet reaches it", () => {
    for (const [given, opens] of [
      [support("game-fivem"), /this template always opens it\..*anyone on the internet/],
      [support(LGSM, "fivem"), /it is OpsCrew that opens it\..*anyone on the internet/],
    ] as const) {
      expect(given).toMatchObject({
        use: "console",
        recommended: false,
        reason: expect.stringMatching(opens),
      });
    }
    expect(support(LGSM, "cs").reason).not.toMatch(/OpsCrew that opens it/);
  });

  it("offers nothing where the runtime or the protocol isn't supported, and says why", () => {
    const ark = structuredClone(entry("game-ark").template);
    delete ark.game?.rcon;
    expect(gameRconSupport(consoles, ark, { coreVersion: NEXT })).toMatchObject({
      use: "none",
      recommended: false,
      reason: expect.stringMatching(/doesn't set up RCON/),
    });
    expect(support(LGSM, "ql").reason).toMatch(/ZeroMQ/);
    expect(support(LGSM, "nosuchgame").reason).toMatch(/Nobody has checked/);
    for (const [id, name] of [
      ["game-vh", undefined],
      [LGSM, "ql"],
      [LGSM, "nosuchgame"],
    ] as const) {
      expect(support(id, name)).toMatchObject({ use: "none", recommended: false });
    }
  });
});

describe("gameRconSupport on a server without Docker, for every game", () => {
  const all = () => Object.keys(consoles.games).filter((name) => name !== "armar");

  it("offers exactly the games the core sets up, from the release that does", () => {
    for (const name of all()) {
      const { use, reason } = support(LGSM, name);
      expect(use, name).toBe(Object.hasOwn(CORE_RCON_GAMES, name) ? "console" : "none");
      const refusal = CORE_RCON_REFUSALS[name];
      if (refusal !== undefined) {
        expect(reason.toLowerCase(), name).toContain(refusal.toLowerCase());
        expect(reason, name).toMatch(
          /^[A-Z].*, so commands go through the server's own console\.$/,
        );
      }
    }
  });

  it("offers none of them below 0.2.18, with the sentence it always had", () => {
    for (const name of all()) {
      for (const version of ["0.2.17", undefined]) {
        const given = gameRconSupport(consoles, entry(LGSM).template, {
          shortname: name,
          coreVersion: version,
        });
        const fact = gameConsoleOf(consoles, name);
        expect(given, name).toEqual({
          use: "none",
          recommended: false,
          reason:
            fact?.status === "verified"
              ? "OpsCrew can't set up this game's RCON on a server without Docker yet, so commands go through the server's own console."
              : fact?.reason,
        });
      }
    }
  });

  it("recommends only games that confirm each command and keep the password private", () => {
    const recommended = all().filter((name) => support(LGSM, name).recommended);
    for (const name of recommended) {
      const fact = gameConsoleOf(consoles, name);
      expect(fact, name).toMatchObject({ status: "verified", repliesConfirmed: true });
    }
    expect(recommended).toEqual(
      expect.arrayContaining(["css", "cs2", "gmod", "mc", "pmc", "pz", "squad"]),
    );
    // Unconfirmed replies, a password every login can read, and settings that rest on no source.
    for (const name of ["ark", "pw", "cod4", "fctr", "inss", "arma3", "dayz", "eco", "ce"]) {
      expect(recommended, name).not.toContain(name);
    }
    // Nor one whose console the internet reaches, or whose token only its owner can make.
    for (const [name, { port, alsoPublic, token }] of Object.entries(CORE_RCON_GAMES)) {
      const reachable = port === "public" || alsoPublic === true;
      if (reachable || token) expect(recommended, name).not.toContain(name);
      const warned = /can't be private.*anyone on the internet/.test(support(LGSM, name).reason);
      expect(warned, name).toBe(reachable);
    }
    for (const name of ["arma3", "dayz"]) {
      expect(support(LGSM, name).reason).toMatch(/reads its RCON settings has not been checked/);
    }
    expect(support(LGSM, "cs").reason).toMatch(/can't be private.*anyone on the internet/);
    expect(support(LGSM, "sf").reason).toMatch(/you make one in the game/);
    expect(support(LGSM, "fctr").reason).toMatch(/every login on the server can read it/);
  });
});

describe("a dialect's controls", () => {
  it("are shared descriptors that resolve for a server with its RCON port, and only there", () => {
    const { template } = entry(LGSM);
    const { descriptors } = parse(read("catalog/game-controls.yaml"));
    for (const { nativeGames, controls } of Object.values(GAME_RCON_DIALECTS)) {
      const [nativeGame = ""] = nativeGames;
      const refs = controls.map((id) => ({ id, version: 1 }));
      const resolved = (server: Parameters<typeof gameControlContextFor>[1]) =>
        resolveGameControls(descriptors, refs, gameControlContextFor(template, server));
      expect(resolved({ shortname: nativeGame, rconPort: 19999 }).ok).toBe(true);
      expect(resolved({ shortname: nativeGame }).ok).toBe(false);
      expect(resolved({ shortname: "vh", rconPort: 27015 }).ok).toBe(false);
      expect(resolved(undefined).ok).toBe(false);
    }
  });

  it("need only the RCON the agent announces, and keep moderation's confirmation", () => {
    const catalog = parse(read("catalog/game-controls.yaml"));
    const { descriptors } = GameControlCatalogSchema.parse(catalog);
    const kinds = {
      "players.list": null,
      "players.kick": CAPABILITY_MIN_CONFIRMATION["moderation.kick"],
      "players.ban": CAPABILITY_MIN_CONFIRMATION["moderation.ban"],
      "players.ban-permanent": CAPABILITY_MIN_CONFIRMATION["moderation.ban-permanent"],
      "bans.list": null,
      "bans.remove": CAPABILITY_MIN_CONFIRMATION["moderation.unban"],
    };
    for (const { controls } of Object.values<CoreRconDialect>(CORE_RCON_DIALECTS)) {
      for (const { id, handler } of controls) {
        const own = descriptors.find((one) => one.id === id);
        expect(own?.requires.capabilities, id).toEqual(["rcon"]);
        expect(Object.keys(kinds), id).toContain(handler);
        expect(own?.confirmation.required ? own.confirmation.kind : null, id).toBe(
          kinds[handler as keyof typeof kinds],
        );
      }
    }
  });

  it("are each Docker template's own list, whose game has them there", () => {
    const own = [...entries.keys()].filter((id) => (support(id).controls ?? []).length > 0);
    expect(own.length).toBeGreaterThan(0);
    for (const id of own) {
      const { template } = entry(id);
      expect(
        template.gameControls?.controls?.map((one) => one.id),
        id,
      ).toEqual(support(id).controls);
      const game = (coreVersion: string) => {
        const { sampleInputs, files: starter } = entry(id);
        const made = generate(template, starter, sampleInputs, { commit: COMMIT, coreVersion });
        if (!made.ok) throw new Error(JSON.stringify(made.problems));
        return declaredApp(made.generation.declared).game;
      };
      const { port, passwordVar, dialect } = template.game?.rcon ?? {};
      expect(game("0.2.17"), id).toEqual({ console: "rcon", rcon: { port, passwordVar } });
      expect(game(NEXT), id).toEqual({
        console: "rcon",
        rcon: { port, passwordVar, dialect, protocol: "source" },
      });
    }
  });

  it("have the context of a console over RCON too", () => {
    const { template } = entry(LGSM);
    expect(
      gameControlContextFor(template, { shortname: "css", console: "rcon", rconPort: 27015 }),
    ).toEqual({ runtime: "linuxgsm", console: "rcon", hasRcon: true });
  });
});

/** What the game's console runs over. */
const gameTransport = (shortname: string) => {
  const fact = gameConsoleOf(consoles, shortname);
  return fact?.status === "verified" ? fact.transport : "udp";
};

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
    // The core makes the password, so nothing here asks anyone to hold one.
    expect(generation.generatedSecrets).not.toContain("RCON_PASSWORD");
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

  it("gives every game the core sets up its console over RCON, by the plan's agent", () => {
    for (const [name, game] of Object.entries(CORE_RCON_GAMES)) {
      const rconPort = game.port === "own" ? 26000 : 2001;
      // Only a console on the public port decides what players' port is: Satisfactory's is TCP.
      const protocol = game.port === "public" ? gameTransport(name) : "udp";
      const ports = [{ port: 2001, protocol, purpose: "Game traffic." }];
      const generation = run(inputs(name, { console: "rcon", rconPort, ports }));
      expect(generation.gameAgent, name).toEqual({
        console: "rcon",
        rcon: {
          protocol: game.protocol,
          ...(nativeRconDialect(name) && { dialect: nativeRconDialect(name) }),
          port: rconPort,
          passwordVar: "RCON_PASSWORD",
        },
      });
      // A declared console would replace the agent's; the password is the core's to make.
      expect(declaredApp(generation.declared).game, name).not.toHaveProperty("console");
      expect(declaredApp(generation.declared).game, name).not.toHaveProperty("rcon");
      expect(generation.generatedSecrets, name).not.toContain("RCON_PASSWORD");
      expect(declaredApp(generation.declared).app.publicPorts, name).toEqual(ports);
    }
  });

  it("gives a game with controls its RCON beside the local console too", () => {
    for (const [id, { nativeGames, protocol }] of Object.entries(GAME_RCON_DIALECTS)) {
      for (const name of nativeGames) {
        const at = CORE_RCON_GAMES[name]?.port ?? "own";
        const rconPort = at === "own" ? 26000 : 2001;
        expect(refusedAt(inputs(name, { rconPort })), name).toBeUndefined();
        const rcon = run(inputs(name, { rconPort })).gameAgent;
        expect(rcon, name).toEqual({
          rcon: { protocol, dialect: id, port: rconPort, passwordVar: "RCON_PASSWORD" },
        });
        expect(run(inputs(name, { rconPort }), "0.2.17"), name).not.toHaveProperty("gameAgent");
      }
    }
    // On the port the game answers at, as with the console over RCON.
    const wrong = generate(
      entry(LGSM).template,
      entry(LGSM).files,
      inputs("q3", { rconPort: 2002 }),
      {
        commit: COMMIT,
        coreVersion: NEXT,
      },
    );
    expect(wrong).toMatchObject({ ok: false, problems: [{ path: "linuxgsm.rconPort" }] });
  });

  it("holds RCON to the game's own port where it answers there, and off the public ones", () => {
    const problems = (shortname: string, lgsm: Record<string, unknown>, coreVersion = NEXT) => {
      const given = inputs(shortname, { console: "rcon", ...lgsm });
      const result = generate(entry(LGSM).template, entry(LGSM).files, given, {
        commit: COMMIT,
        coreVersion,
      });
      return result.ok ? [] : result.problems.map((problem) => problem.path);
    };
    expect(problems("css", { rconPort: 2001 })).toEqual([]);
    expect(problems("css", { rconPort: 2002 })).toEqual(["linuxgsm.rconPort"]);
    expect(problems("css", { rconPort: 2001 }, "0.2.17")).toEqual(["linuxgsm.rconPort"]);
    expect(problems("mc", { rconPort: 2001 })).toEqual(["linuxgsm.ports[0].port"]);
    const both = [
      { port: 2001, protocol: "udp", purpose: "Game traffic." },
      { port: 2001, protocol: "tcp", purpose: "Game traffic." },
    ];
    expect(problems("css", { rconPort: 2001, ports: both })).toEqual(["linuxgsm.ports[1].port"]);
    expect(refusedAt(inputs("arma3", { console: "rcon", rconPort: 2303 }))).toBeUndefined();
  });

  it("never lets the game's real RCON port be public, whichever UDP port is the game's", () => {
    const ports = [
      { port: 27020, protocol: "udp", purpose: "SourceTV." },
      { port: 27015, protocol: "udp", purpose: "Game traffic." },
      { port: 27015, protocol: "tcp", purpose: "Query." },
    ];
    const problems = (shortname: string, rconPort: number, given: object[], more = {}) => {
      const result = generate(
        entry(LGSM).template,
        entry(LGSM).files,
        inputs(shortname, { console: "rcon", rconPort, ports: given }, more),
        { commit: COMMIT, coreVersion: NEXT },
      );
      return result.ok ? [] : result.problems;
    };
    expect(problems("css", 27020, ports)).toEqual([
      {
        path: "linuxgsm.ports[2].port",
        message: expect.stringMatching(/make 27015 public for UDP alone/),
      },
    ]);
    expect(problems("css", 27015, ports.slice(0, 2))).toEqual([]);
    // A console on the port players use shares it with everything there.
    expect(problems("cs", 27015, ports.slice(1))).toEqual([]);
    // Over the console's own protocol: Satisfactory's is TCP, GoldSrc's UDP.
    expect(problems("sf", 27015, ports.slice(0, 2))).toMatchObject([
      { path: "linuxgsm.rconPort", message: expect.stringMatching(/public TCP ports/) },
    ]);
    expect(problems("sf", 27015, ports)).toEqual([]);
  });

  it("refuses `console: rcon` for a game the core sets up no RCON for", () => {
    const { template, files: starter } = entry(LGSM);
    const byDefault = { ...template, game: { console: "rcon" as const } };
    const rcon = inputs("ql", { console: "rcon", rconPort: 25575 });
    const generated = (t: typeof template, given: unknown, coreVersion: string) =>
      generate(t, starter, given, { commit: COMMIT, coreVersion });
    const refused = {
      ok: false,
      problems: [
        {
          path: "linuxgsm.console",
          message: expect.stringMatching(
            /ZeroMQ.*Set `console: "linuxgsm"`.*remove `rconPort`.*controls over/,
          ),
        },
      ],
    };
    expect(generated(template, rcon, "0.2.17").ok).toBe(true);
    expect(generated(template, rcon, NEXT)).toEqual(refused);
    const defaulted = inputs("ql", { rconPort: 25575 });
    expect(generated(byDefault, defaulted, "0.2.17").ok).toBe(true);
    expect(generated(byDefault, defaulted, NEXT)).toEqual(refused);
    // The message's fix works, on the same template.
    expect(generated(byDefault, inputs("ql", { console: "linuxgsm" }), NEXT).ok).toBe(true);
    // The agent carries RCON, and every Git host's pipeline sets the agent up.
    const onGitea = generate(
      template,
      starter,
      inputs("mc", { console: "rcon", rconPort: 25575 }),
      {
        commit: COMMIT,
        coreVersion: NEXT,
        gitHost: "gitea",
      },
    );
    expect(onGitea).toMatchObject({
      ok: true,
      generation: { gameAgent: { console: "rcon", rcon: { port: 25575 } } },
    });
  });

  it("keeps old Source RCON inputs valid whose TCP port is the UDP query's number", () => {
    const old = inputs("rust", { console: "rcon", rconPort: 28017 }, { queryPort: 28017 });
    expect(refusedAt(old)).toBeUndefined();
    expect(declaredApp(run(old, "0.2.17").declared).game).toMatchObject({ rcon: { port: 28017 } });
  });

  it("says to remove a port that this console doesn't use", () => {
    const message = inputsSchemaFor(entry(LGSM).template).safeParse(
      inputs("bb2", { rconPort: 27015 }),
    ).error?.issues[0]?.message;
    expect(message).toMatch(/remove `rconPort`/);
  });

  it("refuses the port for another game, and one the server already uses", () => {
    expect(refusedAt(inputs("bb2", { rconPort: 27015 }))).toEqual(["linuxgsm.rconPort"]);
    expect(refusedAt(inputs("armar", { rconPort: 17777 }, { queryPort: 17777 }))).toEqual([
      "linuxgsm.rconPort",
    ]);
    // A console on the port players use shares it with the query.
    const shared = inputs("cs", { console: "rcon", rconPort: 27015 }, { queryPort: 27015 });
    const template = structuredClone(entry(LGSM).template);
    const block = template.extensions?.gamesrv as { queries: Record<string, object> };
    block.queries.cs = { protocol: "a2s", port: 27015 };
    expect(inputsSchemaFor(template).safeParse(shared).error).toBeUndefined();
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
