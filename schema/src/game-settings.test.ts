import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { readTree } from "../../scripts/read-tree";
import { bytes, fixtureTree } from "./__fixtures__/catalog";
import {
  type CatalogEntry,
  fieldName,
  GAME_SETTINGS_CATALOG_FILE,
  GameConfigFileSchema,
  type GameSettings,
  GameSettingsSchema,
  gameSettingsOf,
  isSecretConfigField,
  settingVariables,
  templateRuntime,
  validateCatalog,
} from "./index";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const RAW = parse(readFileSync(`${ROOT}/${GAME_SETTINGS_CATALOG_FILE}`, "utf8"));

let files: Map<string, Uint8Array>;
let settings: GameSettings;
let games: CatalogEntry[];

beforeAll(async () => {
  files = await readTree(ROOT, ["catalog.yaml", "catalog", "templates"]);
  const result = validateCatalog(files, { requireGameSettingsCatalog: true });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  if (result.gameSettings === undefined) throw new Error("the catalog has the settings' file");
  settings = result.gameSettings;
  games = result.templates.filter(
    ({ template }) => template.category === "game" && templateRuntime(template) === "docker",
  );
}, 60_000);

/** Arma Reforger's JSON file, as its LinuxGSM image keeps it: no template has the game yet. */
function reforger() {
  return {
    path: "serverfiles/armarserver_config.json",
    format: "json",
    requireStopped: true,
    fields: [
      { pointer: "/game/name", label: "Server name", type: "string", maxLength: 100 },
      { pointer: "/game/maxPlayers", label: "Player limit", type: "integer", min: 1, max: 128 },
      {
        pointer: "/game/gameProperties/disableThirdPerson",
        label: "Disable third-person view",
        type: "boolean",
      },
      { pointer: "/rcon/password", type: "string", secret: true },
      { pointer: "/game/password", type: "string", secret: true },
      { pointer: "/game/passwordAdmin", type: "string", secret: true },
    ],
    // biome-ignore lint/suspicious/noExplicitAny: tests change the description freely.
  } as any;
}

/** A game's `key=value` file. */
function properties() {
  return {
    path: "serverfiles/server.properties",
    format: "properties",
    fields: [
      { pointer: "/max-players", label: "Player limit", type: "integer", min: 1, max: 100 },
      { pointer: "/rcon.password", type: "string", secret: true },
    ],
    // biome-ignore lint/suspicious/noExplicitAny: tests change the description freely.
  } as any;
}

/** What is wrong with a file, each problem as `field: message`. */
// biome-ignore lint/suspicious/noExplicitAny: tests give broken descriptions.
function problemsOf(base: any, change: (file: any) => void = () => {}): string[] {
  const file = structuredClone(base);
  change(file);
  return (GameConfigFileSchema.safeParse(file).error?.issues ?? []).map(
    (issue) => `${fieldName(issue.path)}: ${issue.message}`,
  );
}

/** What is wrong with the catalog's own file after a change. */
// biome-ignore lint/suspicious/noExplicitAny: tests change the parsed YAML freely.
function problemsAfter(change: (raw: any) => void): string[] {
  const raw = structuredClone(RAW);
  change(raw);
  return (GameSettingsSchema.safeParse(raw).error?.issues ?? []).map(
    (issue) => `${fieldName(issue.path)}: ${issue.message}`,
  );
}

describe("a described file", () => {
  it("takes Arma Reforger's JSON and a key=value file", () => {
    expect(problemsOf(reforger())).toEqual([]);
    expect(problemsOf(properties())).toEqual([]);
    const file = GameConfigFileSchema.parse(reforger());
    expect(file.fields.filter(isSecretConfigField).map((field) => field.pointer)).toEqual([
      "/rcon/password",
      "/game/password",
      "/game/passwordAdmin",
    ]);
  });

  it.each([
    ["the same setting twice", "/game/name"],
    ["an object that holds another setting", "/game"],
    ["a value inside another setting", "/game/maxPlayers/most"],
  ])("refuses %s", (_, pointer) => {
    expect(
      problemsOf(reforger(), (file) =>
        file.fields.push({ pointer, label: "Other", type: "string", maxLength: 10 }),
      ),
    ).toEqual(["fields[6].pointer: repeats or contains another field's pointer"]);
  });

  it("compares names as the game does: in any letter case in a cvars file", () => {
    const field = { label: "Name", type: "string", maxLength: 10 };
    const file = { path: "serverfiles/a.cfg", format: "cvars", fields: [] };
    expect(
      problemsOf(file, (f) => {
        f.fields = [
          { ...field, pointer: "/sv_tags" },
          { ...field, pointer: "/SV_Tags" },
        ];
      }),
    ).toEqual(["fields[1].pointer: repeats or contains another field's pointer"]);
  });

  it.each([
    "../server.json",
    "serverfiles/../../etc/server.json",
    "serverfiles/./server.json",
    "/data/serverfiles/server.json",
    "serverfiles//server.json",
    "serverfiles\\server.json",
    "C:/server.json",
    "config-lgsm/armarserver/server.json",
    ".ssh/server.json",
    "serverfiles/.hidden.json",
    "opscrew/plan.json",
    "serverfiles/secrets.json",
    "serverfiles/my server.json",
  ])("refuses the path %s", (path) => {
    expect(
      problemsOf(reforger(), (file) => {
        file.path = path;
      }),
    ).toEqual([
      expect.stringMatching(
        /^path: must be a path relative to the game's data folder that the core/,
      ),
    ]);
  });

  it("refuses a secret marked editable, declared or not", () => {
    expect(
      problemsOf(reforger(), (file) => {
        file.fields[3].access = "read-write";
      }),
    ).toEqual(['fields[3]: Unrecognized key: "access"']);
    expect(
      problemsOf(reforger(), (file) => {
        file.fields[3] = {
          pointer: "/rcon/password",
          label: "RCON password",
          type: "string",
          maxLength: 32,
        };
      }),
    ).toContainEqual(expect.stringMatching(/^fields\[3\]\.pointer: names a secret/));
  });

  it.each([
    ["/a2s/port", "PORT"],
    ["/publicAddress", "ADDRESS"],
    ["/game/scenarioPath", "PATH"],
    ["/game/startCommand", "COMMAND"],
    ["/game/mods", "MODS"],
    ["/game/adminList", "ADMIN"],
  ])("refuses to offer %s for a change", (pointer, part) => {
    expect(
      problemsOf(reforger(), (file) => {
        file.fields = [{ pointer, label: "Other", type: "string", maxLength: 10 }];
      }),
    ).toEqual([expect.stringContaining(`holds ${part}, which the core grants only with`)]);
  });

  it.each([
    "/ops",
    "/white-list",
    "/enforce-whitelist",
    "/allow-list",
    "/banned-players",
    "/online-mode",
    "/level-name",
    "/management-server-tls-keystore",
    "/ServerSettings/AllowedCheaterSteamIDs",
  ])("refuses to offer %s, which the core would grant", (pointer) => {
    const file = {
      path: "serverfiles/server.json",
      format: "json",
      fields: [{ pointer, label: "A name", type: "string", maxLength: 10 }],
    };
    expect(GameConfigFileSchema.safeParse(file).error?.issues).toEqual([
      expect.objectContaining({ message: expect.stringContaining("never offers for a change") }),
    ]);
  });

  it("refuses an unsupported format, and one that doesn't fit the file", () => {
    expect(
      problemsOf(reforger(), (file) => {
        file.format = "binary";
      }),
    ).toEqual([expect.stringMatching(/^format: /)]);
    expect(
      problemsOf(reforger(), (file) => {
        file.format = "toml";
      }),
    ).toEqual(["format: doesn't match the file: toml takes .toml"]);
  });

  it("refuses limits that don't hold", () => {
    expect(
      problemsOf(properties(), (file) => {
        file.fields[0].min = 200;
      }),
    ).toEqual(["fields[0].min: must not be above max"]);
  });
});

describe("the catalog's settings", () => {
  it("have every Docker game template, and no other", () => {
    expect(Object.keys(settings.templates).sort()).toEqual(
      games.map(({ template }) => template.id).sort(),
    );
  });

  it("say why a game has none, and otherwise offer nothing read-only", () => {
    const without = games.flatMap(({ template }) => {
      const fact = gameSettingsOf(settings, template.id);
      if (fact === undefined) throw new Error(`${template.id} is described`);
      if ("reason" in fact) return [template.id];
      for (const { fields } of fact.configFields) {
        const offered = fields.flatMap((field) => (isSecretConfigField(field) ? [] : [field]));
        expect(offered.length).toBeGreaterThan(0);
        // The schema takes a port, an address, a path or a list only with `access: read`.
        expect(offered.filter((field) => field.access !== "read-write")).toEqual([]);
      }
      return [];
    });
    expect(without).toEqual(["game-vh"]);
  });

  it("share one profile between the games of one file", () => {
    const users = Object.entries(settings.templates).flatMap(([id, entry]) =>
      "configFields" in entry && entry.configFields.some((f) => f.profile === "minecraft-java")
        ? [id]
        : [],
    );
    expect(users).toEqual([
      "game-mc",
      "game-minecraft-curseforge",
      "game-minecraft-fabric",
      "game-minecraft-forge",
      "game-minecraft-modrinth",
      "game-minecraft-neoforge",
      "game-pmc",
    ]);
  });

  it("start a path in the data folder: beside serverfiles for a file of the game user's home", () => {
    const paths = (id: string) => {
      const fact = gameSettingsOf(settings, id);
      return fact !== undefined && "configFields" in fact
        ? [fact.root, ...fact.configFields.map(({ path }) => path)]
        : [];
    };
    expect(paths("game-mc")).toEqual(["/data", "serverfiles/server.properties"]);
    expect(paths("game-pz")).toEqual(["/data", "Zomboid/Server/pzserver.ini"]);
    expect(paths("game-minecraft-fabric")).toEqual(["/data", "server.properties"]);
    expect(paths("example-game")).toEqual(["/factorio", "config/server-settings.json"]);
  });

  it("offer no setting that a variable of the template sets", () => {
    // What itzg/minecraft-server writes into server.properties at each start.
    const written: Record<string, string> = {
      LEVEL: "/level-name",
      ENABLE_RCON: "/enable-rcon",
      RCON_PORT: "/rcon.port",
      RCON_PASSWORD: "/rcon.password",
      MOTD: "/motd",
      DIFFICULTY: "/difficulty",
      MODE: "/gamemode",
      FORCE_GAMEMODE: "/force-gamemode",
      MAX_PLAYERS: "/max-players",
      VIEW_DISTANCE: "/view-distance",
      SIMULATION_DISTANCE: "/simulation-distance",
      SPAWN_PROTECTION: "/spawn-protection",
      PLAYER_IDLE_TIMEOUT: "/player-idle-timeout",
      ALLOW_FLIGHT: "/allow-flight",
      HIDE_ONLINE_PLAYERS: "/hide-online-players",
    };
    const loaders = games.filter(({ template }) => template.id.startsWith("game-minecraft-"));
    expect(loaders).toHaveLength(5);
    for (const { template } of loaders) {
      const fact = gameSettingsOf(settings, template.id);
      if (fact === undefined || "reason" in fact) throw new Error(`${template.id} has settings`);
      const set = new Set(settingVariables(template).map((env) => written[env]));
      const offered = fact.configFields.flatMap(({ fields }) =>
        fields.filter((field) => !isSecretConfigField(field)).map(({ pointer }) => pointer),
      );
      expect(offered.filter((pointer) => set.has(pointer))).toEqual([]);
      expect(offered.every((pointer) => Object.values(written).includes(pointer))).toBe(true);
    }
  });

  it("cite what they rest on, and keep nothing unused", () => {
    expect(problemsAfter(() => {})).toEqual([]);
    expect(
      problemsAfter((raw) => {
        raw.templates["game-vh"].source = ["nowhere"];
        raw.profiles.unused = structuredClone(raw.profiles.rust);
        raw.templates["game-pw"].configFields[0].profile = "missing";
      }),
    ).toEqual(
      expect.arrayContaining([
        "templates.game-vh.source[0]: cites `nowhere`, which `sources` doesn't list",
        "templates.game-pw.configFields[0].profile: is `missing`, which `profiles` doesn't list",
        "profiles.unused: is used by no template; remove it",
        "sources.vh-start: is cited by nothing; remove it",
      ]),
    );
  });

  it("check each file with its profile, and refuse a file described twice", () => {
    expect(
      problemsAfter((raw) => {
        raw.templates["game-mc"].configFields[0].path = "serverfiles/server.yml";
        raw.templates["game-pmc"].configFields.push(raw.templates["game-pmc"].configFields[0]);
      }),
    ).toEqual([
      "templates.game-mc.configFields[0].format: doesn't match the file: properties takes .properties",
      "templates.game-pmc.configFields: must not describe the same file twice",
    ]);
  });

  it("refuse an empty or vague reason, and a version they don't know", () => {
    expect(
      problemsAfter((raw) => {
        raw.templates["game-vh"].reason = "None.";
      }),
    ).toHaveLength(1);
    expect(
      problemsAfter((raw) => {
        raw.schemaVersion = 2;
      }),
    ).toEqual([expect.stringMatching(/^schemaVersion: /)]);
  });
});

describe("validateCatalog", () => {
  it("leaves out settings of a later format, and refuses them where the file is required", () => {
    const raw = structuredClone(RAW);
    raw.profiles["minecraft-java"].format = "later";
    const later = new Map([...files, [GAME_SETTINGS_CATALOG_FILE, bytes(stringify(raw))]]);
    const result = validateCatalog(later);
    expect(result.ok && result.templates.length).toBeGreaterThan(0);
    expect(result.ok && result.gameSettings).toBeUndefined();
    expect(validateCatalog(later, { requireGameSettingsCatalog: true }).ok).toBe(false);
  });

  /** The catalog with its settings' file changed. */
  // biome-ignore lint/suspicious/noExplicitAny: tests change the parsed YAML freely.
  function validated(change: (raw: any) => void) {
    const raw = structuredClone(RAW);
    change(raw);
    return validateCatalog(
      new Map([...files, [GAME_SETTINGS_CATALOG_FILE, bytes(stringify(raw))]]),
    );
  }

  it("fails when a Docker game has neither settings nor a reason", () => {
    const result = validated((raw) => {
      delete raw.templates["game-vh"];
      raw.sources = Object.fromEntries(
        Object.entries(raw.sources).filter(([label]) => label !== "vh-start"),
      );
    });
    expect(result).toEqual({
      ok: false,
      problems: [
        {
          path: "templates/game-vh/template.yaml",
          message: expect.stringMatching(/^isn't in `catalog\/game-settings\.yaml`: add `game-vh`/),
        },
      ],
    });
  });

  it("fails when the data folder isn't one the template keeps", () => {
    const result = validated((raw) => {
      raw.templates["game-pw"].root = "/srv";
    });
    expect(result).toEqual({
      ok: false,
      problems: [
        {
          path: "templates/game-pw/template.yaml",
          message: expect.stringMatching(/^keeps no `storage` at `\/srv`/),
        },
      ],
    });
  });

  it("takes an older catalog without the file, unless it is required", async () => {
    const older = await fixtureTree();
    older.delete(GAME_SETTINGS_CATALOG_FILE);
    const result = validateCatalog(older);
    expect(result.ok && result.gameSettings).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(validateCatalog(older, { requireGameSettingsCatalog: true })).toEqual({
      ok: false,
      problems: [
        { path: GAME_SETTINGS_CATALOG_FILE, message: expect.stringMatching(/^is missing/) },
      ],
    });
  });
});
