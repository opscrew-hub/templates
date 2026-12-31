/**
 * A game's curated overlay, `overlays/games/<shortname>.yaml`: what LinuxGSM doesn't publish for a
 * game (ports with their protocols and purposes, memory, disk and download, the saves folder, the editable
 * configs, the mod folders, the secrets the member gives, GameSrv's flags and the console's save and
 * broadcast commands), each fact citing the sources it comes from. `pnpm games:generate` writes a game's template only when its overlay
 * exists, so it never guesses a port.
 */
import { z } from "zod";
import {
  DOCKER_COMMAND_RCON_PROTOCOLS,
  GAME_CONTROLS_SCHEMA_VERSION,
  GAME_QUERY_PROTOCOLS,
  GameControlRefsSchema,
} from "../../schema/src/index";

/** A source's label, such as `guide`: what a fact cites it by. */
const LABEL = /^[a-z][a-z0-9-]*$/;

/** Labels the generator gives its own sources; an overlay's sources take other names. */
export const GENERATOR_LABELS: readonly string[] = [
  "serverlist",
  "registry",
  "image",
  "base",
  "base-user",
  "node-registry",
  "node-image",
  "node-licence",
  "agent",
  "core-workers",
  "core-env",
  "core-mounts",
  "core-deploys",
  "core-console",
  "core-answers",
  "core-health",
];

/** The labels of the sources a fact comes from: at least one. */
const CitesSchema = z
  .array(z.string().regex(LABEL, { message: "must be a source's label" }))
  .min(1);

/** A page on the web, over HTTPS. */
const HttpsUrlSchema = z.url({ protocol: /^https$/, message: "must be an https:// address" });

/**
 * A path relative to `/data`, LinuxGSM's home in the container, such as `serverfiles/game.cfg`:
 * parts of letters, digits, `.`, `_` or `-` joined by single `/`, never `.` or `..`.
 */
export const DataPathSchema = z
  .string()
  .refine(
    (path) =>
      path
        .split("/")
        .every((part) => /^[A-Za-z0-9._-]+$/.test(part) && part !== "." && part !== ".."),
    {
      message:
        "must be a path relative to `/data`, such as `serverfiles/server.cfg`: no leading or trailing `/`, no `.` or `..`",
    },
  );

/**
 * A folder under `/data` that the game's mod loader reads mods from, such as
 * `serverfiles/BepInEx/plugins`. GameSrv's own rule for a `modFolders` entry: a relative path of up
 * to 8 parts of at most 64 letters, digits or `._-` each, none starting with a dot (so no `.`, `..`
 * or hidden folder), joined by single `/`; at most 200 characters.
 */
export const ModFolderSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}(?:\/[A-Za-z0-9_][A-Za-z0-9._-]{0,63}){0,7}$/, {
    message:
      "must be a folder relative to `/data`, such as `serverfiles/mods`: up to 8 parts of letters, digits and `._-` joined by single `/`, none starting with a dot",
  });

/**
 * Whether `path` is in one of LinuxGSM's own folders, `lgsm` (its scripts, data and default
 * configs) or `config-lgsm` (its instance configs), at any depth. LinuxGSM sources its `.cfg`
 * files there as Bash, so this covers every `.cfg` in a LinuxGSM config folder too.
 */
export function isLinuxGsmConfig(path: string): boolean {
  return path.split("/").some((part) => part === "lgsm" || part === "config-lgsm");
}

/** Endings of a file a game runs as code, such as Project Zomboid's SandboxVars `.lua`. */
const CODE_ENDINGS = [".lua", ".sh", ".js", ".py", ".rb"];

/** Whether `path` is a file a game runs as code, by its ending in any case. */
export function isCode(path: string): boolean {
  const lower = path.toLowerCase();
  return CODE_ENDINGS.some((ending) => lower.endsWith(ending));
}

/** A yes-or-no fact about the game, with its sources. */
const FlagSchema = z.strictObject({ value: z.boolean(), source: CitesSchema });

/** Where a broadcast command takes GameSrv's message, as GameSrv's own block names it. */
const BROADCAST_PLACEHOLDER = "{message}";

/**
 * A command typed at the game server's console, as GameSrv's block takes it: one line of printable
 * ASCII, at most 120 characters, with no space at either end.
 */
const ConsoleCommandSchema = z
  .string()
  .max(120)
  .regex(/^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/, {
    message:
      "must be one line of at most 120 printable ASCII characters, with no space at either end",
  });

/** Where LinuxGSM's own pages are: its repositories, their raw files, its site and its documentation. */
const LINUXGSM_PAGES =
  /^https:\/\/(?:(?:github|raw\.githubusercontent)\.com\/GameServerManagers|(?:[a-z0-9-]+\.)*linuxgsm\.com)(?:[/?#]|$)/i;

/**
 * Whether one of the sources `cites` names isn't LinuxGSM's: what LinuxGSM sets for a game's query
 * is a hint, so a query fact needs another page. Whether that page is the game's or Valve's own is
 * for the reviewer to check.
 */
export function hasSourceBesidesLinuxGsm(
  overlay: { readonly sources: Readonly<Record<string, { readonly url: string }>> },
  cites: readonly string[],
): boolean {
  return cites.some((label) => {
    const url = overlay.sources[label]?.url;
    return url !== undefined && !LINUXGSM_PAGES.test(url);
  });
}

/** One game's overlay. */
export const OverlaySchema = z
  .strictObject({
    /** LinuxGSM's shortname, such as `vh`: the file's name and the `shortname` in its game list. */
    shortname: z.string().regex(/^[a-z][a-z0-9]{0,30}$/, {
      message: "must be LinuxGSM's shortname, such as `vh`: lower-case letters and digits",
    }),
    /** One sentence on what the server is. */
    summary: z.string().min(1),
    /**
     * False for a game nobody can deploy yet: its template is an `example`, which the dashboard
     * never offers. A note then says why.
     */
    offered: z.boolean().default(true),
    /** The game's home page. */
    homepage: HttpsUrlSchema,
    /** The game's own terms, as an SPDX `LicenseRef-`; the image's scripts are MIT. */
    licence: z.strictObject({
      id: z.string().regex(/^LicenseRef-[A-Za-z0-9.-]+$/, {
        message:
          "must be a `LicenseRef-` id naming the game's terms, such as `LicenseRef-Game-EULA`",
      }),
      source: CitesSchema,
    }),
    /** The date the sources were read. */
    read: z.iso.date(),
    /**
     * Every page a fact comes from, by label: its address and what it says. A fact no official page
     * publishes cites the page that was checked, whose `says` says so and why the figure was chosen.
     */
    sources: z.record(
      z.string().regex(LABEL, { message: "must be a label such as `guide`" }),
      z.strictObject({ url: HttpsUrlSchema, says: z.string().min(1) }),
    ),
    /** The public ports players and server lists reach. */
    ports: z
      .array(
        z.strictObject({
          port: z.int().min(1).max(65535),
          protocol: z.enum(["tcp", "udp"]),
          /** What it is for, such as `Game traffic from players.` */
          purpose: z.string().min(1),
          source: CitesSchema,
        }),
      )
      .min(1),
    /** Memory in MB. */
    memoryMb: z
      .strictObject({
        minimum: z.int().positive(),
        recommended: z.int().positive(),
        source: CitesSchema,
      })
      .refine((memory) => memory.minimum <= memory.recommended, {
        path: ["minimum"],
        message: "is above `recommended`",
      }),
    /** Disk space in GB: the game's files, its saves and LinuxGSM's backups. */
    diskGb: z.strictObject({ value: z.number().positive(), source: CitesSchema }),
    /**
     * What the game's first install downloads, in GB (10^9 bytes): the generator gives a deploy
     * its time to wait from it (`installSecondsFor`).
     */
    downloadGb: z.strictObject({ value: z.number().positive(), source: CitesSchema }),
    /** The folder the game keeps its saves in, relative to `/data`. */
    saves: z.strictObject({ path: DataPathSchema, source: CitesSchema }),
    /**
     * The database the game keeps in its folder, such as `SQLite's players.db`: a snapshot then stops
     * the game while it copies the folder. Left out when the saves are plain files.
     */
    database: z.strictObject({ name: z.string().min(1), source: CitesSchema }).optional(),
    /**
     * The config files the dashboard may propose edits to, relative to `/data`. GameSrv's editor
     * shows and writes a whole file, so a file that holds a password isn't one, nor is LinuxGSM's
     * own config ({@link isLinuxGsmConfig}) or a file the game runs as code ({@link isCode}).
     * None when no file is left; a note then says why.
     */
    editableConfigs: z.array(
      z.strictObject({
        path: DataPathSchema.refine((path) => !isLinuxGsmConfig(path), {
          message:
            "is LinuxGSM's own config, which LinuxGSM sources as Bash: a free edit there runs code, so it is never an editable config (GameSrv renders LinuxGSM's settings from a checked schema)",
        }).refine((path) => !isCode(path), {
          message:
            "is a file the game runs as code (`.lua`, `.sh`, `.js`, `.py` or `.rb`): a free edit there runs code, so it is never an editable config (its settings come through GameSrv's settings editor)",
        }),
        source: CitesSchema,
      }),
    ),
    /**
     * The folders under `/data` the game's mod loader reads mods from, from the loader's or the
     * game's own documentation; none when the server takes no mods or no source names the folder
     * (a note then says why). GameSrv installs a mod only into one of them.
     */
    modFolders: z
      .array(z.strictObject({ path: ModFolderSchema, source: CitesSchema }))
      .max(16)
      .default([]),
    /**
     * The game's terms the server operator must accept before the server runs, such as Mojang's
     * EULA: the template asks the member for it as a required setting with no default, so it is
     * never accepted silently. `label` says who accepts what; `url` is the terms' page.
     */
    eula: z
      .strictObject({ url: HttpsUrlSchema, label: z.string().min(1), source: CitesSchema })
      .optional(),
    /**
     * The game's secrets: ones the member gives, such as FiveM's server license key, and, with
     * `generated`, ones OpsCrew makes, such as an admin password. The template declares each as a
     * reference the vault fills into the app's variable `env`, never a value. `label` is what the
     * dashboard calls it. The game's start step, never a template file, hands it to the game.
     */
    secrets: z
      .array(
        z.strictObject({
          key: z.string().regex(/^[a-z][a-z0-9-]*$/, {
            message: "must be a key such as `license-key`: lower-case letters, digits and `-`",
          }),
          label: z.string().min(1),
          env: z.string().regex(/^[A-Z][A-Z0-9_]*$/, {
            message:
              "must be a variable such as `GAME_LICENSE_KEY`: upper-case letters, digits and `_`",
          }),
          generated: z.literal(true).optional(),
          source: CitesSchema,
        }),
      )
      .default([]),
    /**
     * Choices the game's start step reads, such as who can join: the template asks for each as an
     * `enum` setting with a default. `label` says what each value does. The start step refuses any
     * other value (start-steps/choices.test.ts).
     */
    choices: z
      .array(
        z
          .strictObject({
            key: z.string().regex(/^[a-z][a-z0-9-]*$/, {
              message: "must be a key such as `players`: lower-case letters, digits and `-`",
            }),
            label: z.string().min(1),
            env: z.string().regex(/^[A-Z][A-Z0-9_]*$/, {
              message:
                "must be a variable such as `GAME_PLAYERS`: upper-case letters, digits and `_`",
            }),
            values: z.array(z.string().regex(/^[a-z][a-z0-9-]*$/)).min(2),
            default: z.string(),
            source: CitesSchema,
          })
          .refine((choice) => choice.values.includes(choice.default), {
            path: ["default"],
            message: "must be one of `values`",
          }),
      )
      .default([]),
    /**
     * The game's start step also starts the game process itself: the image sets LinuxGSM's
     * `preexecutable` to the step with `--launch-game`, for every LinuxGSM command run in the
     * container, one run with `docker exec` included.
     */
    launchThroughStep: z.literal(true).optional(),
    /**
     * Why the game's start step needs `FOWNER` too, for a step that, as root, sets the mode of a
     * file or folder the game's user owns: the end of "`FOWNER`: ", as the template's comment says
     * it. Left out, the container doesn't get that capability.
     */
    fownerFor: z.string().min(1).optional(),
    /** The template's `upgradeNote`: what an existing project must do to move to it. */
    upgradeNote: z.string().min(1).optional(),
    /** Whether the server takes remote console commands over RCON. */
    rconSupported: FlagSchema,
    /**
     * Console commands go over the game's RCON, on this private TCP port, so their answers come
     * back (the template's `game.rcon.commands`). Only for a game whose RCON the shared entrypoint
     * turns on with the password in `RCON_PASSWORD`, or its own start step with the generated secret
     * `passwordVar` names: while RCON doesn't answer, no command reaches the game. `protocol` is what
     * the game speaks when that isn't Source RCON; `fivem` is on the game's own public port, over UDP.
     */
    rconCommands: z
      .strictObject({
        port: z.int().min(1).max(65535),
        protocol: z.enum(DOCKER_COMMAND_RCON_PROTOCOLS).optional(),
        passwordVar: z.string().optional(),
        source: CitesSchema,
      })
      .optional(),
    /** Whether the game's client finds the server through a DNS SRV record. */
    srvSupported: FlagSchema,
    /**
     * Whether the server answers Steam's A2S queries, which GameSrv rate-limits. `false` from a
     * source other than LinuxGSM's says the game is verified not to ({@link hasSourceBesidesLinuxGsm}).
     */
    a2sQueryProtection: FlagSchema,
    /**
     * The UDP port the server answers Steam's A2S queries on: the game agent asks it for the player
     * count. Only, and always, for a server that answers them. It publishes nothing: a port players
     * and server lists reach is in `ports` too.
     */
    queryPort: z
      .strictObject({
        /** Left out when the game has no reliable default: the owner names it. */
        port: z.int().min(1).max(65535).optional(),
        /**
         * The protocol, once the game's or Valve's own pages say the server answers it there: the
         * template then offers the query to OpsCrew's game server agent. LinuxGSM's config is only
         * a hint, so with that alone it stays out.
         */
        protocol: z.enum(GAME_QUERY_PROTOCOLS).optional(),
        source: CitesSchema,
      })
      .optional(),
    /**
     * The console command that saves the world while the game runs, such as `save`: a backup sends
     * it, waits for the save, then copies the world. Only where the game's or LinuxGSM's own pages
     * document it; without one, a backup stops the game first.
     */
    saveCommand: z.strictObject({ command: ConsoleCommandSchema, source: CitesSchema }).optional(),
    /**
     * How long the save takes, in 5 to 60 whole seconds, before the copy. Only where a source says
     * so, and only with a `saveCommand`; without it, GameSrv waits its default.
     */
    saveSettleSeconds: z
      .strictObject({ value: z.int().min(5).max(60), source: CitesSchema })
      .optional(),
    /**
     * The console command that pauses the game's autosave during a running backup, such as
     * `save-off`. Both or neither with `saveResumeCommand`, and only beside `saveCommand`.
     */
    savePauseCommand: z
      .strictObject({ command: ConsoleCommandSchema, source: CitesSchema })
      .optional(),
    /**
     * The console command that resumes the game's autosave after a running backup, such as
     * `save-on`. Both or neither with `savePauseCommand`, and only beside `saveCommand`.
     */
    saveResumeCommand: z
      .strictObject({ command: ConsoleCommandSchema, source: CitesSchema })
      .optional(),
    /**
     * The console command that tells every player a message, with `{message}` once where the
     * message goes, such as `say {message}`. Only where the game's or LinuxGSM's own pages document
     * it; without one, GameSrv gives players no countdown.
     */
    broadcastCommand: z
      .strictObject({
        command: ConsoleCommandSchema.refine(
          (command) => command.split(BROADCAST_PLACEHOLDER).length === 2,
          { message: "must hold `{message}` exactly once, where GameSrv's message goes" },
        ),
        source: CitesSchema,
      })
      .optional(),
    /**
     * Optional versioned game-control references for this game, referencing shared control
     * descriptors by id with optional safe per-game overrides (issue #45).
     */
    gameControls: z
      .strictObject({
        schemaVersion: z.literal(GAME_CONTROLS_SCHEMA_VERSION, {
          error: `must be ${GAME_CONTROLS_SCHEMA_VERSION}: unsupported game controls schemaVersion`,
        }),
        controls: GameControlRefsSchema,
        source: CitesSchema,
      })
      .optional(),
    /** What else a reader of the template must know, such as a login the install needs. */
    notes: z.array(z.string().min(1)).optional(),
  })
  .superRefine((overlay, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    const labels = Object.keys(overlay.sources);
    for (const label of labels) {
      if (GENERATOR_LABELS.includes(label)) {
        issue(["sources", label], `is a label the generator uses itself; choose another`);
      }
    }
    const used = new Set<string>();
    const cites = (path: (string | number)[], source: readonly string[]) => {
      for (const [i, label] of source.entries()) {
        used.add(label);
        if (!labels.includes(label)) {
          issue([...path, "source", i], `cites \`${label}\`, which \`sources\` doesn't list`);
        }
      }
    };
    cites(["licence"], overlay.licence.source);
    for (const [i, port] of overlay.ports.entries()) cites(["ports", i], port.source);
    cites(["memoryMb"], overlay.memoryMb.source);
    cites(["diskGb"], overlay.diskGb.source);
    cites(["downloadGb"], overlay.downloadGb.source);
    cites(["saves"], overlay.saves.source);
    if (overlay.database !== undefined) cites(["database"], overlay.database.source);
    for (const [i, config] of overlay.editableConfigs.entries()) {
      cites(["editableConfigs", i], config.source);
    }
    for (const [i, folder] of overlay.modFolders.entries()) cites(["modFolders", i], folder.source);
    if (overlay.eula !== undefined) cites(["eula"], overlay.eula.source);
    for (const [i, secret] of overlay.secrets.entries()) cites(["secrets", i], secret.source);
    for (const [i, choice] of overlay.choices.entries()) cites(["choices", i], choice.source);
    for (const flag of ["rconSupported", "srvSupported", "a2sQueryProtection"] as const) {
      cites([flag], overlay[flag].source);
    }
    if (overlay.rconCommands !== undefined) cites(["rconCommands"], overlay.rconCommands.source);
    if (overlay.queryPort !== undefined) cites(["queryPort"], overlay.queryPort.source);
    if (overlay.gameControls !== undefined) cites(["gameControls"], overlay.gameControls.source);
    for (const field of [
      "saveCommand",
      "saveSettleSeconds",
      "savePauseCommand",
      "saveResumeCommand",
      "broadcastCommand",
    ] as const) {
      const fact = overlay[field];
      if (fact !== undefined) cites([field], fact.source);
    }
    if (overlay.saveSettleSeconds !== undefined && overlay.saveCommand === undefined) {
      issue(
        ["saveSettleSeconds"],
        "is only for a game with a `saveCommand`: it is how long that save takes",
      );
    }
    if ((overlay.savePauseCommand === undefined) !== (overlay.saveResumeCommand === undefined)) {
      issue(
        [overlay.savePauseCommand === undefined ? "savePauseCommand" : "saveResumeCommand"],
        "must be given with its pair: `savePauseCommand` and `saveResumeCommand` go together, or neither",
      );
    }
    if (
      (overlay.savePauseCommand !== undefined || overlay.saveResumeCommand !== undefined) &&
      overlay.saveCommand === undefined
    ) {
      issue(
        [overlay.savePauseCommand !== undefined ? "savePauseCommand" : "saveResumeCommand"],
        "is only for a game with a `saveCommand`: pausing autosave only applies to a running backup",
      );
    }
    for (const label of labels) {
      if (!used.has(label)) issue(["sources", label], "is cited by no fact; remove it");
    }
    const ports = new Set<string>();
    for (const [i, { port, protocol }] of overlay.ports.entries()) {
      const key = `${port}/${protocol}`;
      if (ports.has(key)) issue(["ports", i], `lists ${key} twice`);
      ports.add(key);
    }
    if (overlay.rconCommands !== undefined) {
      const { port, protocol, passwordVar } = overlay.rconCommands;
      // 7 Days to Die's console is Telnet, which `rconSupported` doesn't count as RCON.
      if (!overlay.rconSupported.value && protocol !== "telnet") {
        issue(["rconCommands"], "is only for a server that takes RCON (`rconSupported`)");
      }
      if (protocol === "fivem") {
        if (!ports.has(`${port}/udp`)) {
          issue(
            ["rconCommands", "port"],
            "must be the game's own UDP port, where FiveM has its RCON",
          );
        }
      } else if (ports.has(`${port}/tcp`)) {
        issue(["rconCommands", "port"], "is in `ports` over TCP, which would publish RCON");
      }
      if (passwordVar !== undefined) {
        const own = overlay.secrets.some(
          (secret) => secret.env === passwordVar && secret.generated,
        );
        if (!own || protocol === "fivem") {
          issue(
            ["rconCommands", "passwordVar"],
            "must be the variable of a `generated` secret of this overlay, and FiveM takes none",
          );
        }
      }
    }
    const { queryPort } = overlay;
    if (overlay.a2sQueryProtection.value && queryPort === undefined) {
      issue(
        ["queryPort"],
        "is needed: the server answers Steam's A2S queries (`a2sQueryProtection`), so name the UDP port the game agent asks for its player count",
      );
    } else if (!overlay.a2sQueryProtection.value && queryPort !== undefined) {
      issue(
        ["queryPort"],
        "is only for a server that answers Steam's A2S queries (`a2sQueryProtection`)",
      );
    } else if (queryPort !== undefined) {
      const { port, protocol, source } = queryPort;
      if (port !== undefined && ports.has(`${port}/tcp`) && !ports.has(`${port}/udp`)) {
        issue(
          ["queryPort", "port"],
          "is in `ports` over TCP only: Steam's A2S queries go over UDP",
        );
      }
      if (protocol === undefined && port === undefined) {
        issue(["queryPort"], "names neither a `port` nor a verified `protocol`");
      }
      if (protocol !== undefined && !hasSourceBesidesLinuxGsm(overlay, source)) {
        issue(
          ["queryPort", "protocol"],
          "cites only LinuxGSM, whose config is a hint: cite the game's or Valve's own page, or leave `protocol` out",
        );
      }
    }
    const configs = new Set<string>();
    for (const [i, { path }] of overlay.editableConfigs.entries()) {
      if (configs.has(path)) issue(["editableConfigs", i, "path"], `lists \`${path}\` twice`);
      configs.add(path);
    }
    for (const field of ["key", "env"] as const) {
      const seen = new Set<string>();
      for (const [i, secret] of overlay.secrets.entries()) {
        const value = secret[field];
        if (seen.has(value)) issue(["secrets", i, field], `lists \`${value}\` twice`);
        seen.add(value);
      }
    }
    const folders = new Set<string>();
    for (const [i, { path }] of overlay.modFolders.entries()) {
      if (folders.has(path)) issue(["modFolders", i, "path"], `lists \`${path}\` twice`);
      folders.add(path);
    }
  });
export type Overlay = z.infer<typeof OverlaySchema>;
