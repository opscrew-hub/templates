/**
 * How each game takes console commands from outside (`catalog/game-consoles.yaml`): the RCON
 * protocol it was verified to speak and where its private settings are, or why OpsCrew can't use
 * one. A file of its own, because a reader of an earlier schema refuses a field it doesn't know in
 * a template, and leaves other files alone.
 */
import { z } from "zod";
import { CORE_RCON_DIALECTS } from "./core-rcon-dialects";
import { CORE_RCON_GAMES, CORE_RCON_PROTOCOLS, CORE_RCON_REFUSALS } from "./core-rcon-games";
import { coreAtLeast } from "./core-version";
import { PortSchema } from "./smtp";
import { DOCKER_COMMAND_RCON_PROTOCOLS, type Template, templateRuntime } from "./template";

/** Where the consoles' file is in the catalog. */
export const GAME_CONSOLES_CATALOG_FILE = "catalog/game-consoles.yaml";

/** The RCON protocols the core's agent speaks, each with its transport, as the core lists them. */
export const GAME_RCON_TRANSPORTS: typeof CORE_RCON_PROTOCOLS = CORE_RCON_PROTOCOLS;
export type GameRconProtocol = keyof typeof GAME_RCON_TRANSPORTS;
export const GAME_RCON_PROTOCOLS = Object.keys(GAME_RCON_TRANSPORTS) as [
  GameRconProtocol,
  ...GameRconProtocol[],
];

/** One file of a game's that the core writes RCON's settings to. Each name is a JSON Pointer. */
export interface CoreRconWrite {
  /** `data` is the game's `serverfiles`, `home` the folder around it. */
  readonly root: "data" | "home";
  readonly file: string;
  readonly format: string;
  readonly password?: string;
  readonly port?: string;
  readonly defaultPort?: number;
  readonly enabled?: { readonly pointer: string; readonly text: readonly [string, string] };
  readonly address?: string;
  readonly create?: true;
}

/** One game whose RCON the core sets up on bare metal, as in the generated `core-rcon-games.ts`. */
export interface CoreRconGame {
  /** The first OpsCrew release that sets it up. */
  readonly since: string;
  readonly protocol: string;
  /**
   * `game`: RCON is on the number of the game's own port. `own`: a private port of its own.
   * `public`: the console answers on the very port players reach.
   */
  readonly port: "game" | "own" | "public";
  /**
   * OpsCrew uses the private `port`, but the game takes the same password over UDP too, on the port
   * players reach: its console is no more private than with `port: "public"`.
   */
  readonly alsoPublic?: true;
  readonly writes: readonly CoreRconWrite[];
  /** The settings are written only while the game is stopped. */
  readonly whenStopped?: true;
  readonly emptyIsOff?: true;
  /** RCON's password is the game's own admin password too. */
  readonly adminPassword?: true;
  readonly keepPassword?: true;
  /** Nothing else turns the console on: it is OpsCrew that opens it. */
  readonly offAtFirst?: true;
  readonly logsPassword?: true;
  readonly token?: true;
  /** The game's answers carry packet id 0 or the login's instead of the command's. */
  readonly zeroId?: true;
  /** The password is a start parameter, which every login on the server can read. */
  readonly startParameter?: true;
  /** The game's developer has deprecated its RCON. */
  readonly deprecated?: true;
}

/** The first core release that sets up RCON on bare metal for any game but by a dialect. */
const NATIVE_CONSOLE_SINCE = "0.2.18";

/** What the core at `coreVersion` sets up for the LinuxGSM game `shortname` on bare metal. */
export function nativeRconGame(
  shortname: string,
  coreVersion: string | undefined,
): CoreRconGame | undefined {
  const game = Object.hasOwn(CORE_RCON_GAMES, shortname) ? CORE_RCON_GAMES[shortname] : undefined;
  return game !== undefined && coreAtLeast(coreVersion, game.since) ? game : undefined;
}

/**
 * Whether the core's list says that the answers of `shortname`'s RCON carry packet id 0 or the
 * login's. Such a game's Docker template needs `game.rcon.zeroId`, and no other may have it.
 */
export function gameHasZeroId(shortname: string): boolean {
  return Object.hasOwn(CORE_RCON_GAMES, shortname) && CORE_RCON_GAMES[shortname]?.zeroId === true;
}

/** The core's own reason for setting up no RCON for `shortname` on bare metal, as a sentence. */
export function nativeRconRefusal(shortname: string): string {
  const reason = Object.hasOwn(CORE_RCON_REFUSALS, shortname)
    ? (CORE_RCON_REFUSALS[shortname] ?? "")
    : "OpsCrew has no confirmed RCON settings for it";
  return `${reason.charAt(0).toUpperCase()}${reason.slice(1)}, so commands go through the server's own console.`;
}

/** What the core takes for one input of a control. */
export type CoreControlParam =
  | { readonly type: "integer"; readonly min: number; readonly max: number }
  | { readonly type: "string"; readonly pattern: string; readonly maxLength: number };

/** One game's own command set over RCON, as in the generated `core-rcon-dialects.ts`. */
export interface CoreRconDialect {
  /** The first OpsCrew release that has it so. */
  readonly since: string;
  readonly protocol: string;
  /** Whether OpsCrew's agent speaks it to a game in Docker too. */
  readonly docker: boolean;
  /** The LinuxGSM games it is for on bare metal. */
  readonly nativeGames: readonly string[];
  /** What the agent can do to the game's players, each by a descriptor in `catalog/game-controls.yaml`. */
  readonly controls: readonly {
    readonly id: string;
    /** The core's own name for it: the id, or the part before what this game's inputs differ in. */
    readonly handler: string;
    readonly params: Readonly<Record<string, CoreControlParam>>;
  }[];
}

export type GameRconDialect = keyof typeof CORE_RCON_DIALECTS;
const GAME_RCON_DIALECT_IDS = Object.keys(CORE_RCON_DIALECTS) as GameRconDialect[];

/**
 * The core's command sets by id, each with the protocol it speaks, the games it is for and the ids
 * of its controls. It has only what the core's own table has, so no game is named here.
 */
export const GAME_RCON_DIALECTS = Object.fromEntries(
  GAME_RCON_DIALECT_IDS.map((id) => {
    const { protocol, since, docker, nativeGames, controls }: CoreRconDialect =
      CORE_RCON_DIALECTS[id];
    return [
      id,
      {
        protocol: protocol as GameRconProtocol,
        since,
        docker,
        nativeGames,
        controls: controls.map((control) => control.id),
      },
    ];
  }),
) as unknown as Readonly<
  Record<
    GameRconDialect,
    {
      readonly protocol: GameRconProtocol;
      readonly since: string;
      readonly docker: boolean;
      readonly nativeGames: readonly string[];
      readonly controls: readonly string[];
    }
  >
>;

/** The dialect the agent may use for the LinuxGSM game `shortname` on bare metal, if it has one. */
export function nativeRconDialect(shortname: string): GameRconDialect | undefined {
  return GAME_RCON_DIALECT_IDS.find((id) => GAME_RCON_DIALECTS[id].nativeGames.includes(shortname));
}

/** The controls of `dialect` with the core at `coreVersion`; none below the release that has it. */
function controlsOf(
  dialect: GameRconDialect | undefined,
  coreVersion: string | undefined,
): { controls?: readonly string[] } {
  if (dialect === undefined) return {};
  const { since, controls } = GAME_RCON_DIALECTS[dialect];
  return coreAtLeast(coreVersion, since) ? { controls } : {};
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

/**
 * The words a console command starts with, in lower case and in any script, with one space between
 * them: `find`, `mot de passe`, `пароль`.
 */
const CommandWordsSchema = z
  .string()
  .max(64)
  .regex(/^\p{L}[\p{L}\p{M}\p{N}_.-]*(?: [\p{L}\p{M}\p{N}_.-]+)*$/u, {
    message:
      "must be the words a command starts with, such as `showoptions`, one space between them",
  })
  .refine((words) => words === words.normalize("NFC").toLowerCase(), {
    message: "must be in lower case and in Unicode's composed form (NFC)",
  });

/** The commands whose answer the console doesn't show, each by the words it starts with. */
const HiddenAnswersSchema = z
  .array(CommandWordsSchema)
  .min(1)
  .refine((list) => new Set(list).size === list.length, { message: "lists a command twice" });

/** A part of a config file, such as `RconPlugin`, `/Script/Pal.PalGameWorldSettings` or `Host Settings`. */
const SectionSchema = z.string().regex(/^[A-Za-z/][A-Za-z0-9._/ -]*$/, {
  message: "must be the section's name, without brackets",
});

/** Where the game reads its RCON settings: names only, never a value. */
const SettingsSchema = z.strictObject({
  file: FileSchema.optional(),
  /**
   * A part of what OpsCrew writes there rests on no source, such as the file's place or the address:
   * never recommended by itself. The profile's `reason` says which part, else it is the place.
   */
  inferred: z.literal(true).optional(),
  /** The part of the file they are in, such as an INI section. */
  section: SectionSchema.optional(),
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
  /** Whether it is known that the game answers a command, so a reply proves it arrived. */
  repliesConfirmed: z.boolean(),
  /**
   * The game's answers don't carry the command's id: they have 0, or the login's. OpsCrew reads that
   * only where its own list says so too.
   */
  zeroId: z.literal(true).optional(),
  /** What the game's start line needs for RCON, which LinuxGSM's doesn't have: its owner adds it. */
  startOption: z
    .string()
    .regex(/^[-+][A-Za-z][A-Za-z0-9_-]*$/, {
      message: "must be one start option, such as `-usercon`",
    })
    .optional(),
  /**
   * For a game that makes its console's token itself: the commands of the game's own console that
   * make one and that end them all.
   */
  tokenCommands: z.strictObject({ create: KeySchema, end: KeySchema }).optional(),
  /** The game's documented port, a private one: only a template's `ports` publishes a port. */
  defaultPort: PortSchema.optional(),
  /** Left out for a game that has none, because it makes its console's token itself. */
  settings: SettingsSchema.optional(),
  /** The colour codes the game's answers can have: `section` is `§` and one character after it. */
  colorCodes: z.enum(["section"]).optional(),
  /**
   * What stands between several commands on one line. A console with one takes words in double
   * quotes too, and there the character separates nothing: `say "a; b"` is one command.
   */
  commandSeparator: z.literal(";").optional(),
  /** The commands whose answer isn't shown, for each game of the profile without its own list. */
  hiddenAnswers: HiddenAnswersSchema.optional(),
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
  /**
   * The commands whose answer the console doesn't show, each by the words it starts with, in every
   * language the server's console takes. For any game, also one without RCON.
   */
  hiddenAnswers: HiddenAnswersSchema.optional(),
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
      const { settings } = profile;
      if (settings === undefined && game.file !== undefined) {
        issue([...path, "file"], "is only for a game whose profile has `settings`");
      } else if (settings !== undefined && (game.file ?? settings.file) === undefined) {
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
      const dialect = nativeRconDialect(name);
      const speaks = dialect && GAME_RCON_DIALECTS[dialect].protocol;
      if (speaks !== undefined && speaks !== profile.protocol) {
        issue(
          [...path, "profile"],
          `speaks \`${profile.protocol}\`, but OpsCrew's controls over this game's players speak \`${speaks}\``,
        );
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
export type GameConsoleFact = {
  /**
   * The console commands whose answer isn't shown; left out for a game that has none. An entry is
   * one word or several with one space between them, and matches a command that is the entry, or
   * starts with it and a space. Before comparing, split the line at `commandSeparator`, take the
   * quotes off, and put the command in lower case and NFC with one space between its words.
   */
  hiddenAnswers?: string[];
} & (
  | (Omit<z.infer<typeof VerifiedSchema>, "settings" | "source"> & {
      transport: "tcp" | "udp";
      /** The core's own command set for the game, when OpsCrew can act on its players. */
      dialect?: GameRconDialect;
      settings?: z.infer<typeof SettingsSchema> & { file: string };
      /** The pages it comes from. */
      evidence: string[];
    })
  | { status: "unsupported" | "none" | "unknown"; reason: string; evidence: string[] }
);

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
  const hidden = game.hiddenAnswers && { hiddenAnswers: game.hiddenAnswers };
  if (profile.status !== "verified") {
    return { status: profile.status, reason: game.reason ?? profile.reason, evidence, ...hidden };
  }
  const { source: _source, settings, ...rest } = profile;
  const reason = game.reason ?? profile.reason;
  const defaultPort = game.defaultPort ?? profile.defaultPort;
  const dialect = nativeRconDialect(shortname);
  return {
    ...rest,
    ...(reason !== undefined && { reason }),
    ...(defaultPort !== undefined && { defaultPort }),
    transport: GAME_RCON_TRANSPORTS[profile.protocol],
    ...(dialect !== undefined && { dialect }),
    ...(settings !== undefined && {
      settings: { ...settings, file: game.file ?? settings.file ?? "" },
    }),
    ...hidden,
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

/** The first core release whose agent speaks each protocol to a game in Docker. */
const AGENT_SPEAKS: Readonly<Partial<Record<GameRconProtocol, string>>> = {
  source: "0.2.15",
  bercon: "0.2.18",
};

/** Whether the core speaks `protocol` in Docker for a LinuxGSM image's console commands alone. */
function isDockerCommandProtocol(protocol: GameRconProtocol): boolean {
  return (DOCKER_COMMAND_RCON_PROTOCOLS as readonly GameRconProtocol[]).includes(protocol);
}

/** The first core release that sends a LinuxGSM image's console commands over RCON in Docker. */
export const RCON_COMMANDS_SINCE = "0.2.18";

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
  /**
   * The shared descriptors in `catalog/game-controls.yaml` that act on the game's players; left out
   * for a game that has none. On bare metal both consoles take them.
   */
  controls?: readonly string[];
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

  const native = templateRuntime(template) === "linuxgsm";
  const dialect = fact.status === "verified" ? fact.dialect : undefined;
  // A game outside the core's list has RCON for its controls alone.
  const listed = Object.hasOwn(CORE_RCON_GAMES, game ?? "");
  const controlsOnly = native && dialect !== undefined && !listed;
  if (native && !controlsOnly && coreAtLeast(coreVersion, NATIVE_CONSOLE_SINCE)) {
    const own = listed ? CORE_RCON_GAMES[game ?? ""] : undefined;
    if (own === undefined || fact.status !== "verified") return none(nativeRconRefusal(game ?? ""));
    if (!coreAtLeast(coreVersion, own.since)) {
      return none(`This game's RCON needs OpsCrew ${own.since} or later.`, own.since);
    }
    const inferred = fact.settings?.inferred === true;
    const why = [fact.reason ?? (inferred ? INFERRED : undefined), ...nativeWarnings(own)].filter(
      (line) => line !== undefined,
    );
    if (why.length === 0) why.push(fact.repliesConfirmed ? CONFIRMED : UNCONFIRMED);
    return {
      use: "console",
      recommended: fact.repliesConfirmed && isSecure(own) && !inferred,
      reason: why.join(" "),
      ...controlsOf(dialect, coreVersion),
    };
  }
  if (fact.status !== "verified") return none(fact.reason);
  if (native && !controlsOnly) {
    return none(
      "OpsCrew can't set up this game's RCON on a server without Docker yet, so commands go through the server's own console.",
    );
  }
  // Beside LinuxGSM's own console, `game.rcon` is for commands, which the core takes later.
  const answers = template.game?.console === "linuxgsm" && template.game.rcon !== undefined;
  if (!native && template.game?.console !== "rcon" && !answers) {
    return none(
      "This template doesn't set up RCON in the game's container, so commands go through the server's own console.",
    );
  }
  const speaks = AGENT_SPEAKS[fact.protocol];
  const needsCore =
    answers && (speaks !== undefined || isDockerCommandProtocol(fact.protocol))
      ? RCON_COMMANDS_SINCE
      : speaks;
  if (needsCore === undefined) {
    return none("OpsCrew speaks this game's RCON only on a server without Docker.");
  }
  if (!coreAtLeast(coreVersion, needsCore)) {
    return none(`This game's RCON needs OpsCrew ${needsCore} or later.`, needsCore);
  }
  if (controlsOnly) {
    return {
      use: "controls",
      recommended: fact.repliesConfirmed,
      reason:
        fact.reason ??
        "Approved controls go over the game's private RCON; commands go through the server's own console.",
      ...controlsOf(dialect, coreVersion),
    };
  }
  // The one protocol whose console a container has on the port players use.
  const isPublic = fact.protocol === "fivem";
  return {
    use: "console",
    recommended: fact.repliesConfirmed && !isPublic,
    reason: isPublic
      ? [fact.reason, ALWAYS_OPENED, PUBLIC_CONSOLE].filter((line) => line !== undefined).join(" ")
      : (fact.reason ?? CONFIRMED),
    ...(dialect !== undefined &&
      !answers &&
      GAME_RCON_DIALECTS[dialect].docker &&
      controlsOf(dialect, coreVersion)),
  };
}

const CONFIRMED = "Commands go over the game's private RCON, and the game confirms each one.";
const OPENED = "The game has its console off, and it is OpsCrew that opens it.";
const ALWAYS_OPENED = "The game has its console off, and this template always opens it.";
const PUBLIC_CONSOLE =
  "Its console answers on the port players use, so it can't be private: anyone on the internet can try passwords there.";
const INFERRED =
  "Where the game reads its RCON settings has not been checked yet, so RCON may stay off.";
const UNCONFIRMED =
  "Commands go over the game's private RCON. That it answers each one has not been checked on a live server yet.";

/** Whether whoever has the RCON password of `game` can use it from the internet. */
function isReachable(game: CoreRconGame): boolean {
  return game.port === "public" || game.alsoPublic === true;
}

/** Whether nobody but OpsCrew can read or reuse the RCON password the core sets for `game`. */
function isSecure(game: CoreRconGame): boolean {
  return (
    !isReachable(game) &&
    game.startParameter === undefined &&
    game.adminPassword === undefined &&
    game.logsPassword === undefined &&
    game.token === undefined &&
    game.deprecated === undefined
  );
}

/** What the core's list says people should know before they choose RCON for `game`. */
function nativeWarnings(game: CoreRconGame): string[] {
  return [
    game.startParameter &&
      "LinuxGSM passes its RCON password as a start parameter, so every login on the server can read it.",
    game.logsPassword && "The game writes its RCON password to its own log.",
    game.offAtFirst && OPENED,
    isReachable(game) && PUBLIC_CONSOLE,
    game.token &&
      "The game makes the console's token itself: after the first deploy you make one in the game and give it to OpsCrew.",
  ].filter((line) => typeof line === "string");
}
