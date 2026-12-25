/**
 * How each game takes console commands from outside (`catalog/game-consoles.yaml`): the RCON
 * protocol it was verified to speak and where its private settings are, or why OpsCrew can't use
 * one. A file of its own, because a reader of an earlier schema refuses a field it doesn't know in
 * a template, and leaves other files alone.
 */
import { z } from "zod";
import { coreAtLeast } from "./core-version";
import { PortSchema } from "./smtp";
import { type Template, templateRuntime } from "./template";

/** Where the consoles' file is in the catalog. */
export const GAME_CONSOLES_CATALOG_FILE = "catalog/game-consoles.yaml";

/**
 * The RCON protocols the core's agent speaks (its `GAME_RCON_PROTOCOLS`), each with its transport:
 * Valve's Source RCON, and BattlEye's framing. A copy of the core's list: once the core's 0.2.18
 * `declared.schema.json` is in `scripts/__fixtures__/core/`, compare them in a test.
 */
export const GAME_RCON_TRANSPORTS = { source: "tcp", bercon: "udp" } as const;
export type GameRconProtocol = keyof typeof GAME_RCON_TRANSPORTS;
export const GAME_RCON_PROTOCOLS = Object.keys(GAME_RCON_TRANSPORTS) as [
  GameRconProtocol,
  ...GameRconProtocol[],
];

/**
 * The core's `GAME_RCON_DIALECTS`: a game's own command set, with the protocol it speaks and the
 * one LinuxGSM game that may use it on bare metal. A copy too, to be compared the same way.
 */
export const GAME_RCON_DIALECTS = {
  "arma-reforger": { protocol: "bercon", nativeGame: "armar" },
} as const satisfies Record<string, { protocol: GameRconProtocol; nativeGame: string }>;
export type GameRconDialect = keyof typeof GAME_RCON_DIALECTS;
export const GAME_RCON_DIALECT_IDS = Object.keys(GAME_RCON_DIALECTS) as [
  GameRconDialect,
  ...GameRconDialect[],
];

/** The dialect the agent may use for the LinuxGSM game `shortname` on bare metal, if it has one. */
export function nativeRconDialect(shortname: string): GameRconDialect | undefined {
  return GAME_RCON_DIALECT_IDS.find((id) => GAME_RCON_DIALECTS[id].nativeGame === shortname);
}

const LabelSchema = z.string().regex(/^[a-z][a-z0-9-]*$/, {
  message: "must be a label such as `minecraft-wiki`: lower-case letters, digits and `-`",
});
const ShortnameSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/, {
  message: "must be a LinuxGSM shortname such as `armar`",
});
const CitesSchema = z.array(LabelSchema).min(1);
/** One plain sentence or two, which people read in the dashboard. */
const ReasonSchema = z.string().trim().min(1).max(300);
/** A config file, relative to LinuxGSM's folder. */
const FileSchema = z
  .string()
  .regex(/^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/, {
    message: "must be a relative path such as `serverfiles/server.properties`",
  });
const KeySchema = z.string().regex(/^[A-Za-z][A-Za-z0-9._-]*$/, {
  message: "must be the setting's name, never its value",
});

/** Where the game reads its RCON settings: names only, never a value. */
const SettingsSchema = z.strictObject({
  file: FileSchema.optional(),
  /** The part of the file they are in, such as an INI section. */
  section: KeySchema.optional(),
  /** The switch, when a password alone doesn't turn RCON on. */
  enableName: KeySchema.optional(),
  /** Named so, because the secret scan refuses a `password` with a value. */
  passwordName: KeySchema,
  /** Left out when RCON shares the game's port. */
  portName: KeySchema.optional(),
});

const VerifiedSchema = z.strictObject({
  status: z.literal("verified"),
  protocol: z.enum(GAME_RCON_PROTOCOLS),
  dialect: z.enum(GAME_RCON_DIALECT_IDS).optional(),
  /** Whether it is known that the game answers a command, so a reply proves it arrived. */
  repliesConfirmed: z.boolean(),
  /** The game's documented port, a private one: only a template's `ports` publishes a port. */
  defaultPort: PortSchema.optional(),
  settings: SettingsSchema,
  /** What people should know before they use it. */
  reason: ReasonSchema.optional(),
  source: CitesSchema.optional(),
});

/** A profile that names no protocol OpsCrew can use, and why. */
const unusable = <const S extends string>(status: S) =>
  z.strictObject({
    status: z.literal(status),
    reason: ReasonSchema,
    source: CitesSchema.optional(),
  });

const ProfileSchema = z.discriminatedUnion("status", [
  VerifiedSchema,
  /** It has a remote console, in a protocol the core doesn't speak. */
  unusable("unsupported"),
  /** Its own documentation has no remote console. */
  unusable("none"),
  /** No official source settles it. */
  unusable("unknown"),
]);

/** One game: its profile, and what is verified to differ from it. */
const GameSchema = z.strictObject({
  profile: LabelSchema,
  file: FileSchema.optional(),
  defaultPort: PortSchema.optional(),
  reason: ReasonSchema.optional(),
  source: CitesSchema.optional(),
});

/** Pages that are LinuxGSM's: they show where a game's settings are, never which protocol it speaks. */
const LINUXGSM_PAGE =
  /^https:\/\/(?:(?:github|raw\.githubusercontent)\.com\/GameServerManagers|(?:[a-z0-9-]+\.)*linuxgsm\.com)(?:[/?#]|$)/i;

/** `catalog/game-consoles.yaml`. */
export const GameConsolesSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    /** The LinuxGSM release whose every game is under `games`. */
    linuxgsm: z.string().regex(/^v\d+\.\d+\.\d+$/),
    /** The date the sources were read. */
    read: z.iso.date(),
    sources: z.record(
      LabelSchema,
      z.strictObject({ url: z.url({ protocol: /^https$/ }), says: z.string().min(1) }),
    ),
    profiles: z.record(LabelSchema, ProfileSchema),
    games: z.record(ShortnameSchema, GameSchema),
    /** The game of each Docker template whose id isn't `game-<shortname>`. */
    templates: z.record(LabelSchema, ShortnameSchema),
  })
  .superRefine((file, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    const cited = new Set<string>();
    const cites = (path: string[], labels: readonly string[] = []) => {
      for (const [i, label] of labels.entries()) {
        cited.add(label);
        if (!Object.hasOwn(file.sources, label)) {
          issue([...path, "source", i], `cites \`${label}\`, which \`sources\` doesn't list`);
        }
      }
    };
    for (const [name, profile] of Object.entries(file.profiles)) {
      cites(["profiles", name], profile.source);
      if (profile.status !== "verified" || profile.dialect === undefined) continue;
      const speaks = GAME_RCON_DIALECTS[profile.dialect].protocol;
      if (speaks !== profile.protocol) {
        issue(["profiles", name, "dialect"], `speaks \`${speaks}\`, not \`${profile.protocol}\``);
      }
    }
    const used = new Set<string>();
    for (const [name, game] of Object.entries(file.games)) {
      const path = ["games", name];
      cites(path, game.source);
      used.add(game.profile);
      const profile = Object.hasOwn(file.profiles, game.profile)
        ? file.profiles[game.profile]
        : undefined;
      if (profile === undefined) {
        issue([...path, "profile"], `is \`${game.profile}\`, which \`profiles\` doesn't list`);
        continue;
      }
      const source = game.source ?? profile.source ?? [];
      if (profile.status !== "verified") {
        for (const field of ["file", "defaultPort"] as const) {
          if (game[field] !== undefined) {
            issue([...path, field], "is only for a game with a verified protocol");
          }
        }
        if (profile.status !== "unknown" && source.length === 0) {
          issue([...path, "source"], `is needed: \`${profile.status}\` is a fact, so cite it`);
        }
        continue;
      }
      if (game.file === undefined && profile.settings.file === undefined) {
        issue([...path, "file"], "is needed: name the file the game reads its RCON password from");
      }
      const proves = (label: string) => {
        const url = file.sources[label]?.url;
        return url !== undefined && !LINUXGSM_PAGE.test(url);
      };
      if (!source.some(proves)) {
        issue(
          [...path, "source"],
          "cites only LinuxGSM, which shows where the settings are, not which protocol the game speaks: cite the game's own page, or give it a profile that is `unknown`",
        );
      }
      if (profile.dialect !== undefined) {
        const own = GAME_RCON_DIALECTS[profile.dialect].nativeGame;
        if (own !== name) issue([...path, "profile"], `has the dialect of \`${own}\` alone`);
      }
    }
    for (const name of Object.keys(file.profiles)) {
      if (!used.has(name)) issue(["profiles", name], "is used by no game; remove it");
    }
    for (const label of Object.keys(file.sources)) {
      if (!cited.has(label)) issue(["sources", label], "is cited by nothing; remove it");
    }
    for (const [id, game] of Object.entries(file.templates)) {
      if (!Object.hasOwn(file.games, game)) {
        issue(["templates", id], `is for \`${game}\`, which \`games\` doesn't list`);
      }
    }
  });
export type GameConsoles = z.infer<typeof GameConsolesSchema>;

/** What is known of one game's remote console: its profile with the game's own overrides. */
export type GameConsoleFact =
  | (Omit<z.infer<typeof VerifiedSchema>, "settings" | "source"> & {
      transport: "tcp" | "udp";
      settings: z.infer<typeof SettingsSchema> & { file: string };
      /** The pages it comes from. */
      evidence: string[];
    })
  | { status: "unsupported" | "none" | "unknown"; reason: string; evidence: string[] };

/** What the file says of the LinuxGSM game `shortname`; undefined when it doesn't list it. */
export function gameConsoleOf(
  consoles: GameConsoles,
  shortname: string,
): GameConsoleFact | undefined {
  const game = Object.hasOwn(consoles.games, shortname) ? consoles.games[shortname] : undefined;
  const profile = game && consoles.profiles[game.profile];
  if (game === undefined || profile === undefined) return undefined;
  const evidence = (game.source ?? profile.source ?? []).flatMap(
    (label) => consoles.sources[label]?.url ?? [],
  );
  if (profile.status !== "verified") {
    return { status: profile.status, reason: game.reason ?? profile.reason, evidence };
  }
  const { source: _source, settings, ...rest } = profile;
  const reason = game.reason ?? profile.reason;
  const defaultPort = game.defaultPort ?? profile.defaultPort;
  return {
    ...rest,
    ...(reason !== undefined && { reason }),
    ...(defaultPort !== undefined && { defaultPort }),
    transport: GAME_RCON_TRANSPORTS[profile.protocol],
    settings: { ...settings, file: game.file ?? settings.file ?? "" },
    evidence,
  };
}

type ConsoleTemplate = Pick<Template, "id" | "runtime" | "game">;

/** The game `template` runs: the picked `shortname` on bare metal; undefined when not classified. */
export function consoleGameOf(
  consoles: GameConsoles,
  template: Pick<ConsoleTemplate, "id" | "runtime">,
  shortname?: string,
): string | undefined {
  const game =
    templateRuntime(template) === "linuxgsm"
      ? shortname
      : Object.hasOwn(consoles.templates, template.id)
        ? consoles.templates[template.id]
        : /^game-(.+)$/.exec(template.id)?.[1];
  return game !== undefined && Object.hasOwn(consoles.games, game) ? game : undefined;
}

/** The first core release whose agent speaks each protocol. */
const AGENT_SPEAKS: Readonly<Record<GameRconProtocol, string>> = {
  source: "0.2.15",
  bercon: "0.2.18",
};

/** What OpsCrew can do over RCON with a new server of a template, and why not more. */
export interface GameRconSupport {
  /**
   * `console`: console commands go over private RCON. `controls`: only approved controls, such as a
   * kick, can; commands keep the local console. `none`: nothing does.
   */
  use: "console" | "controls" | "none";
  /**
   * Whether a new project should have it without being asked: only when the replies are confirmed
   * too. It never applies to an existing project, whose choice stays as it is.
   */
  recommended: boolean;
  /** Why, in plain words. */
  reason: string;
  /** The core release that would add it, when that is all that is missing. */
  needsCore?: string;
}

/**
 * What a new server of `template` (of the game `shortname`, on bare metal) can do over RCON with
 * the core at `coreVersion`. It decides from the verified protocol, the runtime and the agent, never
 * from a port.
 */
export function gameRconSupport(
  consoles: GameConsoles,
  template: ConsoleTemplate,
  { shortname, coreVersion }: { shortname?: string; coreVersion: string | undefined },
): GameRconSupport {
  const none = (reason: string, needsCore?: string): GameRconSupport => ({
    use: "none",
    recommended: false,
    reason,
    ...(needsCore !== undefined && { needsCore }),
  });
  const game = consoleGameOf(consoles, template, shortname);
  const fact = game === undefined ? undefined : gameConsoleOf(consoles, game);
  if (fact === undefined) return none("Nobody has checked this game's remote console yet.");
  if (fact.status !== "verified") return none(fact.reason);

  const native = templateRuntime(template) === "linuxgsm";
  if (native && fact.dialect === undefined) {
    return none(
      "OpsCrew can't set up this game's RCON on a server without Docker yet, so commands go through the server's own console.",
    );
  }
  if (!native && template.game?.console !== "rcon") {
    return none(
      "This template doesn't set up RCON in the game's container, so commands go through the server's own console.",
    );
  }
  const needsCore = AGENT_SPEAKS[fact.protocol];
  if (!coreAtLeast(coreVersion, needsCore)) {
    return none(`This game's RCON needs OpsCrew ${needsCore} or later.`, needsCore);
  }
  const use = native ? "controls" : "console";
  return {
    use,
    recommended: fact.repliesConfirmed,
    reason:
      fact.reason ??
      (use === "console"
        ? "Commands go over the game's private RCON, and the game confirms each one."
        : "Approved controls go over the game's private RCON; commands go through the server's own console."),
  };
}
