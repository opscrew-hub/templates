/**
 * Generation: a template and a member's inputs into the starter files, the core's declared app
 * (`opscrew/declared.yaml`, schema v1, core feature 066: what the template decides, in the core's
 * own field names), the blockers the core can't express yet, and the requirements kept for a later
 * preflight. Pure and deterministic: the same template, files and inputs give the same bytes and
 * the same SHA-256.
 */
import { stringify } from "yaml";
import { CORE_VERSION, coreAtLeast } from "./core-version";
import {
  type CoreRconGame,
  GAME_RCON_DIALECTS,
  GAME_RCON_TRANSPORTS,
  type GameRconDialect,
  type GameRconProtocol,
  nativeRconDialect,
  nativeRconGame,
  nativeRconRefusal,
  RCON_COMMANDS_SINCE,
} from "./game-consoles";
import { type GameQuery, gameAgentAllowsStatus, gameQueryFor } from "./game-query";
import { GIT_HOSTS, type GitHost, gitHostLimits } from "./git-hosts";
import {
  deriveLinuxGsmAppSlug,
  type GenerationInputs,
  inputsSchemaFor,
  type LinuxGsmAptPackage,
} from "./inputs";
import { findSecretShapes, isCredentialName } from "./secrets";
import {
  defaultLinuxGsmConsole,
  filledFromDomain,
  IMAGE_PLACEHOLDERS,
  openedPorts,
  type PortSwitch,
  relativeToWorkdir,
  type Template,
  templateRuntime,
  withOpenedPorts,
} from "./template";
import { DECLARED_FILE, fieldName, instructions } from "./validate";

/** Default bare-metal LinuxGSM storage root managed by OpsCrew Core Feature 082. */
export const BARE_METAL_STORAGE_DIR = "/srv/gamesrv" as const;

/** Default environment variable name for OpsCrew-generated loopback RCON password. */
export const DEFAULT_RCON_PASSWORD_VAR = "RCON_PASSWORD" as const;

/** Loopback-only host address enforced for bare-metal RCON. */
export const LOOPBACK_RCON_HOST = "127.0.0.1" as const;

/** Strict uppercase environment variable name for OpsCrew-generated loopback RCON password. */
const RCON_PASSWORD_VAR_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const RESERVED_ENV_PREFIXES = ["OPSCREW_", "COMPOSE_"] as const;
const SERVER_SCRIPT_RE = /^[a-z][a-z0-9]{1,31}$/;

/**
 * The `Dockerfile` a template without its own gets: its app image in its `workdir`, which the core
 * reads from the last stage's `WORKDIR` and keeps `storage` relative to.
 */
function defaultDockerfile(template: Template): string {
  return `FROM {{image:app}}\nWORKDIR ${template.workdir ?? "/"}\n`;
}

/** An image placeholder as a Dockerfile's `--from=` or a mount's `from=` value, quoted or not. */
const FROM_OPTION_IMAGE = /(?<![A-Za-z0-9_])from=["']?\{\{image:([a-z][a-z0-9-]*)\}\}/gi;

/** One of the template's images, pinned by its digest. */
export type ImagePin = Template["images"][string];

/**
 * The first core release that deploys each part of a template beyond the web port, one kept
 * folder and the app's own image. Generation for a core at or above it writes the part into the
 * declared app; for an older core, or without a version, it reports the part's blocker as before.
 */
export const CORE_DEPLOYS = {
  /** `app.publicPorts` and `companions[].publicPorts`: the template's `ports` (G3). */
  publicPorts: "0.2.15",
  /** `storage.volumes`: more than one kept folder, or a companion's (G4). */
  volumes: "0.2.15",
  /** `companions`: the images that run as containers of their own (G6). */
  companions: "0.2.15",
  /** `app.capAdd`: the capabilities the app's container gets back (G8). */
  capAdd: "0.2.15",
  /** `app.healthCheck.startPeriodSeconds`. Below it, a template's check with one is `process`. */
  healthStart: "0.2.15",
  /** `app.healthCheck.kind: "linuxgsm"`. Below it, a template's check of that kind is `process`. */
  gameHealth: "0.2.18",
  /** `game`: how the game agent reaches the game's console. Below it, the core's default. */
  game: "0.2.15",
  /** `game.runtime: "linuxgsm"`: bare-metal LinuxGSM game server runtime (G9). */
  linuxgsm: "0.2.16",
  /** The plan's `gameServer.agent.query`: how the game server agent reads the player count. */
  gameQuery: "0.2.18",
  /** The plan's `gameServer.agent.rcon` with a protocol: RCON on bare metal, by the core's list. */
  gameRcon: "0.2.18",
  /** `game.rcon.commands`: a LinuxGSM image's commands over RCON. Below it, the game's console. */
  rconCommands: RCON_COMMANDS_SINCE,
  /** `mailServer` with `runtime: "mailcow"`: dedicated mailcow mail server (G10). */
  mailcow: "0.2.18",
  /** `app.single`: the old version stops before the new one starts (G11). */
  single: "0.2.18",
  /** `app.streaming`: no edge in front of the app. An older core doesn't check that. */
  streaming: "0.2.18",
  /** `security.probeRule`. Below it, the edge blocks the names bots probe for anywhere in a path. */
  probeRule: "0.2.18",
  /** `app.healthTimeoutSeconds`. An older core waits 60 seconds. */
  healthTimeout: "0.2.18",
  /**
   * What an app's own database needs: `app.dependsOn`, `snapshot` in `storage.files` and
   * `storage.volumes[]`, and `companions[].shmSizeMb`. An older core copies every folder while the
   * app runs.
   */
  ownDatabase: "0.2.18",
} as const;

/** A part of {@link CORE_DEPLOYS}. */
export type CorePart = keyof typeof CORE_DEPLOYS;

/**
 * The template targets where the core opens no public port, the app's or a companion's (0.2.15):
 * a Portainer stack publishes only the web address. From 0.2.18 one on a Docker Swarm opens
 * them, but `targets` doesn't tell the two apart, so the whole target stays here. (The core refuses
 * them on localhost, behind a tunnel and on home hosting too, which a member chooses on a server at
 * deploy time.)
 */
export const PUBLIC_PORTS_REFUSED_ON: readonly Template["targets"][number][] = ["portainer"];

/** Whether the core at `coreVersion` deploys `part`: never without a version or with a malformed one. */
export function coreDeploys(part: CorePart, coreVersion: string | undefined): boolean {
  return coreAtLeast(coreVersion, CORE_DEPLOYS[part]);
}

/**
 * What the core's plan can't express yet (spec, "The core's plan and these templates"): G3 no
 * public port but the web one, G4 one persistent folder only, G6 no container from another image,
 * G8 no Linux capability added back to the app's container.
 * G1 (declared app as design input) and G7 (apps without a web process) shipped in OpsCrew 0.2.14.
 * From the core release {@link CORE_DEPLOYS} names, generation writes those parts and keeps a
 * blocker only for what it couldn't write: a port or a folder of an image that runs as neither the
 * app nor a companion (G3, G4), and an image without a companion (G6). G8: below core 0.2.15 the
 * app's container gets back no Linux capability, so the template's `app.capAdd` stays a blocker.
 */
export type Blocker =
  | {
      code: "G3";
      /** A plain sentence naming what the core lacks. */
      message: string;
      /**
       * The targets it holds for: from core 0.2.15, the template's targets where the core opens no
       * public port ({@link PUBLIC_PORTS_REFUSED_ON}), while the rest deploy its ports. Absent, it
       * holds for every target.
       */
      targets?: Template["targets"];
    }
  | {
      code: "G4";
      message: string;
      /** The template's persistent folders, in its order. */
      folders: string[];
    }
  | {
      code: "G6";
      message: string;
      /** The images that would each run as a container of their own, in name order. */
      images: string[];
    }
  | {
      code: "G8";
      message: string;
      /** The template's `app.capAdd`, in its order, which generation left out. */
      capabilities: string[];
    }
  | {
      /**
       * Bare-metal LinuxGSM game server requires OpsCrew Core `>= 0.2.16`.
       * Omits `targets` because bare-metal LinuxGSM only targets `server`.
       */
      code: "G9";
      message: string;
    }
  | {
      /**
       * Dedicated mailcow mail server requires OpsCrew Core `>= 0.2.18`.
       * Omits `targets` because mailcow only targets `server`.
       */
      code: "G10";
      message: string;
    }
  | {
      /** An app that must never run twice (`web.single`) requires OpsCrew Core `>= 0.2.18`. */
      code: "G11";
      message: string;
    };

/** Dedicated mail server declaration (`mailServer` in `opscrew/declared.yaml`, Core 0.2.18). */
export interface DeclaredMailServer {
  schemaVersion: 1;
  mailServer: {
    runtime: "mailcow";
    hostname: string;
    domain: string;
    timezone: string;
  };
  app?: never;
}

/** What a generation writes to `opscrew/declared.yaml`: a declared app, or a dedicated mail server. */
export type Declared = DeclaredApp | DeclaredMailServer;

/** Whether `declared` is a dedicated mail server declaration (`runtime: "mailcow"`). */
export function isDeclaredMailServer(declared: Declared): declared is DeclaredMailServer {
  return "mailServer" in declared && declared.mailServer !== undefined;
}

/**
 * Returns `declared` as a {@link DeclaredApp}, throwing when `declared` is a dedicated mail server
 * declaration instead.
 */
export function declaredApp(declared: Declared): DeclaredApp {
  if (isDeclaredMailServer(declared) || !("app" in declared) || declared.app === undefined) {
    throw new Error("Expected a declared app, got a dedicated mailServer declaration.");
  }
  return declared;
}

/** Bare-metal LinuxGSM configuration emitted under `game.linuxgsm` (Core 0.2.16). */
export interface DeclaredLinuxGsm {
  serverScript: string;
  aptPackages?: LinuxGsmAptPackage[];
  memoryMb?: number;
  cpuQuotaPercent?: number;
}

/** Game server configuration emitted under `game` in `opscrew/declared.yaml`. */
export type DeclaredGame =
  | (Omit<NonNullable<Template["game"]>, "rcon"> & {
      rcon?: {
        port: number;
        passwordVar: string;
        /** From core 0.2.18, with the game's own command set or `commands`: it speaks this protocol. */
        protocol?: GameRconProtocol;
        dialect?: GameRconDialect;
        /** From core 0.2.18, beside LinuxGSM's console: commands go over RCON. */
        commands?: true;
        /** With `commands`: the game's answers carry packet id 0 or the login's. */
        zeroId?: true;
      };
    })
  | {
      runtime: "linuxgsm";
      linuxgsm: DeclaredLinuxGsm;
      /** Left out where the plan's agent has the console: a declared one would replace it. */
      console?: "linuxgsm" | "rcon";
      rcon?: { port: number; passwordVar: string };
    };

/**
 * One of the declared app's variables: its name and whether it is secret, never its value. Where a
 * value comes from (the member, or generated in the member's browser) is never declared.
 */
export interface DeclaredVariable {
  name: string;
  secret: boolean;
  /**
   * True when provision may leave it unset: a setting that isn't required and has no value, a
   * secret the template marks `optional`, and an SMTP login's variables (a relay without a login
   * needs neither).
   */
  optional?: true;
}

/**
 * The core's declared app (`DeclaredAppSchema`, schema v1): what a template decides about the app,
 * with none of the fields design sets (a build's `chosen`, `reason` and `workdir`, a variable's
 * `source`, a service's `version`, `reason` and `licence`, the target, the cost, ...).
 */
export interface DeclaredApp {
  schemaVersion: 1;
  app: {
    port?: number;
    healthPath?: string;
    healthCheck?:
      | { kind: "process" }
      | { kind: "command"; command: string; startPeriodSeconds?: number }
      /** From core 0.2.18. */
      | { kind: "linuxgsm"; installSeconds?: number };
    /** From core 0.2.18: the template's `web.single`. */
    single?: true;
    /** From core 0.2.18: the template's `web.streaming`. */
    streaming?: true;
    /** From core 0.2.18: the template's `web.healthTimeoutSeconds`. */
    healthTimeoutSeconds?: number;
    /** From core 0.2.15: the app's `ports`. */
    publicPorts?: DeclaredPublicPort[];
    releaseCommand?: string;
    /** From core 0.2.18: the template's `dependsOn`. */
    dependsOn?: string[];
    memoryMb: number;
    maxBodyMb?: number;
    /** From core 0.2.15: the template's `app.capAdd`. */
    capAdd?: NonNullable<Template["app"]>["capAdd"];
    env: DeclaredVariable[];
    /**
     * The starter Dockerfile. The core reads the app's folder from its last stage's `WORKDIR`,
     * which validation holds to the template's `workdir` when the template keeps `storage`.
     * Omitted for bare-metal LinuxGSM templates (`runtime: "linuxgsm"`).
     */
    build?: { builder: "own-dockerfile"; runtime: { language: "other" }; probe: "none" };
  };
  processes: {
    workers: { name: string; command: string; memoryMb?: number; stopGraceSeconds?: number }[];
  };
  /** Each backing service by kind, with its options; the core's service catalog picks its version. */
  services: Pick<NonNullable<Template["services"]>[number], "kind" | "memoryMb" | "options">[];
  /**
   * The first `storage` folder, relative to the app's folder: the template's `workdir`. From core
   * 0.2.15, with more than one folder or a companion's, every folder written as a named volume.
   * From core 0.2.18, each says how a snapshot copies it, when the template does.
   */
  storage?:
    | { files: { dir: string; snapshot?: DeclaredVolume["snapshot"] } }
    | { volumes: DeclaredVolume[] };
  /** From core 0.2.15: the images that run as containers of their own. */
  companions?: DeclaredCompanion[];
  /** From core 0.2.15: the template's `game`; from core 0.2.16: also bare-metal `game.runtime: "linuxgsm"`. */
  game?: DeclaredGame;
  mailServer?: never;
  /** From core 0.2.18: the template's `web.probeRule`. */
  security?: { probeRule: "root" };
}

/** One public port outside the web edge (the core's `PublicPortSchema`, 0.2.15). */
export interface DeclaredPublicPort {
  port: number;
  protocol: "tcp" | "udp";
  purpose: string;
}

/** One named volume (the core's `StorageVolumeSchema`, 0.2.15). */
export interface DeclaredVolume {
  name: string;
  /** Relative to the app's folder, as `storage.files.dir` is. */
  dir: string;
  purpose: string;
  /** From core 0.2.18: how a snapshot copies it. */
  snapshot?: "live" | "stopped" | "none";
}

/** One companion container (the core's `CompanionServiceSchema`, 0.2.15). */
export interface DeclaredCompanion {
  /** The template's name for its image. */
  name: string;
  image: ImagePin;
  memoryMb: number;
  /** The `uid:gid` it runs as, as the template gives it; the image's own user without it. */
  user?: string;
  /** Its command in exec form, as the template gives it; the image's own without it. */
  command?: string[];
  envFrom?: string[];
  /** From core 0.2.18: its shared memory. */
  shmSizeMb?: number;
  volumes?: { volume: string; target: string }[];
  publicPorts?: DeclaredPublicPort[];
}

/** The core's `gameServer.agent.rcon` on bare metal (0.2.18). Nothing publishes `port` for RCON. */
export interface GameAgentRcon {
  protocol: GameRconProtocol;
  /** The game's command set, for approved controls. */
  dialect?: GameRconDialect;
  port: number;
  /** The variable OpsCrew generates RCON's password in. */
  passwordVar: string;
}

/** One generation's output. */
export interface Generation {
  /** The catalog commit and the template it comes from. */
  source: { commit: string; template: string; version: string };
  /**
   * The starter files by path, images pinned, with LF line ends; always a `Dockerfile`, and
   * `opscrew/declared.yaml`: {@link Generation.declared} as YAML.
   */
  files: Record<string, string>;
  /** The core's declared output: a declared app, or a dedicated mail server. */
  declared: Declared;
  /** The value of each non-secret variable that has one, by name: settings and SMTP. */
  variables: Record<string, string>;
  /**
   * The variables of the secrets OpsCrew generates (`source: generated`), sorted: the member's
   * browser generates each and seals it into the vault. The declared app never says where a value
   * comes from.
   */
  generatedSecrets: string[];
  /**
   * The secrets that hold an agent's token (`source: agent`), by variable, sorted, each with the
   * dashboard module the token reaches: the member's browser makes each token, registers it for
   * the project and seals it into the vault. Only when the template has any, so another template's
   * output, and its hash, stay as they were.
   */
  agentSecrets?: { env: string; module: string }[];
  /**
   * From core 0.2.18: what to put in the `gameServer.agent` the plan already has. `query` when the
   * game is verified to answer one, its port is known and the template's agent allows `status`.
   * `rcon` on bare metal, when the owner names RCON's port: with `console: rcon` console commands go
   * over it, and without for a game whose commands the agent knows it serves approved controls. The
   * password is only named, never written: the core makes it. It is apart from {@link Generation.declared}, because a declared `game.agent` replaces every grant of
   * the plan's agent, and the core takes none for Docker. Only when there is one, so another
   * template's output, and its hash, stay as they were.
   */
  gameAgent?: { console?: "rcon"; query?: Required<GameQuery>; rcon?: GameAgentRcon };
  /**
   * What doesn't work on the project's Git host, to show before its repository is created
   * ({@link gitHostLimits}). Only when there is any, so GitHub's output stays as it was.
   */
  gitHostLimits?: string[];
  /** What the core can't express yet, by code. */
  blockers: Blocker[];
  /** What the template needs, unchanged, for a later preflight. */
  requirements: Pick<Template, "ports" | "mail" | "resources" | "provides">;
  /** The template's images. */
  pins: Record<string, ImagePin>;
  /** The inputs it was generated with, less the SMTP login (its user name may be a token). */
  inputsRecorded: GenerationInputs;
  /** The SHA-256, as hex, of the rest of this output as JSON with sorted keys. */
  sha256: string;
}

/** A generation, or every problem with the inputs and the starter files. */
export type GenerationResult =
  | { ok: true; generation: Generation }
  | { ok: false; problems: { path: string; message: string }[] };

/**
 * Generates `template` with `inputs` (checked here with {@link inputsSchemaFor}). `files` are its
 * starter files by path under `files/`, as `validateCatalog` returns them; `catalog` names the
 * revision they come from, and `coreVersion` the OpsCrew release the output is for: from the
 * releases {@link CORE_DEPLOYS} names, the declared app holds the parts that release deploys.
 * Without it the output is the one every core since 0.2.14 takes. `gitHost` is where the project's
 * repository is, GitHub unless given: the output is the same on each. Where a host had a limit
 * ({@link gitHostLimits}, none today), the output would say so in {@link Generation.gitHostLimits}
 * and have no {@link Generation.gameAgent}. `target` is where it is deployed: on a Portainer a folder
 * with `snapshot: stopped` gets its `snapshotOnPortainer`, or `none`, so a template with such a folder
 * that takes both targets needs it. A placeholder naming an image the template lacks is a problem, and
 * so is a malformed `coreVersion`.
 */
export function generate(
  template: Template,
  files: Readonly<Record<string, string>>,
  inputs: unknown,
  catalog: { commit: string; coreVersion?: string; gitHost?: GitHost; target?: Target },
): GenerationResult {
  if (templateRuntime(template) === "linuxgsm") {
    return generateLinuxGsm(template, files, inputs, catalog);
  }
  if (templateRuntime(template) === "mailcow") {
    return generateMailcow(template, files, inputs, catalog);
  }
  const parsed = inputsSchemaFor(template).safeParse(inputs);
  const problems = [
    ...(parsed.error?.issues ?? []).map((issue) => ({
      path: fieldName(issue.path),
      message: issue.message,
    })),
    ...unknownImages(template, files),
    ...credentialVariables(template),
    ...(catalog.coreVersion === undefined || CORE_VERSION.test(catalog.coreVersion)
      ? []
      : [
          {
            path: "coreVersion",
            message: "must be an OpsCrew release's version such as `0.2.15`",
          },
        ]),
    ...gitHostProblems(catalog.gitHost),
    ...(catalog.target === undefined || template.targets.includes(catalog.target)
      ? []
      : [{ path: "target", message: `must be one of: ${template.targets.join(", ")}` }]),
    ...(catalog.target === undefined && targetMatters(template, catalog.coreVersion)
      ? [
          {
            path: "target",
            message: `is missing: this template's snapshots differ by target. Give one of: ${template.targets.join(", ")}`,
          },
        ]
      : []),
  ];
  if (!parsed.success || problems.length > 0) return { ok: false, problems };
  const given = parsed.data;

  const limits = gitHostLimits(template, catalog.gitHost ?? "github");
  const { env, variables } = environment(template, given);
  const opened = withOpenedPorts(template, given.settings);
  const written = parts(
    opened,
    files,
    catalog.coreVersion,
    new Set(env.map((v) => v.name)),
    catalog.target,
  );
  const app = declared(template, env, written, catalog.coreVersion);
  // Variables are unique in a template, so no two compare equal.
  const agentSecrets = (template.secrets ?? [])
    .flatMap(({ source, env, module }) =>
      source === "agent" && module !== undefined ? [{ env, module }] : [],
    )
    .sort((a, b) => (a.env < b.env ? -1 : 1));
  const output: Omit<Generation, "sha256"> = {
    source: { commit: catalog.commit, template: template.id, version: template.version },
    // In the declared app's key order, the core's; a long command stays on one line.
    files: { ...starterFiles(template, files), [DECLARED_FILE]: stringify(app, { lineWidth: 0 }) },
    declared: app,
    variables,
    generatedSecrets: (template.secrets ?? [])
      .filter((secret) => secret.source === "generated")
      .map((secret) => secret.env)
      .sort(),
    ...(agentSecrets.length > 0 && { agentSecrets }),
    ...(limits.length > 0
      ? { gitHostLimits: limits }
      : gameAgent(agentQuery(template, given, catalog.coreVersion))),
    blockers: blockersOf(opened, written, openedPorts(template, given.settings)),
    requirements: {
      ...(opened.ports && { ports: opened.ports }),
      ...(template.mail && { mail: template.mail }),
      resources: template.resources,
      ...(template.provides && { provides: template.provides }),
    },
    pins: template.images,
    inputsRecorded: withoutClosedPorts(template, withoutLogin(given)),
  };
  const canonical = sortKeys(output) as Omit<Generation, "sha256">;
  return {
    ok: true,
    generation: { ...canonical, sha256: sha256Hex(JSON.stringify(canonical)) },
  };
}

/**
 * `inputs` without a switch that only opens a port and is off: the output, and its hash, are then the
 * same as before the template had it.
 */
function withoutClosedPorts(template: Template, inputs: GenerationInputs): GenerationInputs {
  const off = new Set(
    (template.settings ?? []).flatMap(({ key, env, opens }) =>
      env === undefined && opens !== undefined && inputs.settings[key] === false ? [key] : [],
    ),
  );
  if (off.size === 0) return inputs;
  const kept = Object.entries(inputs.settings).filter(([key]) => !off.has(key));
  return { ...inputs, settings: Object.fromEntries(kept) };
}

/**
 * {@link Generation.gameAgent}'s query for the core at `coreVersion`, or none. The owner's port wins.
 * On bare metal every game shares the server's loopback, so the default counts only while this game
 * listens there, among its own UDP ports: on a second server with moved ports it would be the other
 * game's.
 */
function agentQuery(
  template: Template,
  inputs: GenerationInputs,
  coreVersion: string | undefined,
): Required<GameQuery> | undefined {
  const query = gameQueryFor(template, inputs.linuxgsm?.shortname);
  if (!query || !coreDeploys("gameQuery", coreVersion) || !gameAgentAllowsStatus(template)) {
    return undefined;
  }
  const defaultHolds =
    inputs.linuxgsm === undefined ||
    inputs.linuxgsm.ports.some(({ port, protocol }) => protocol === "udp" && port === query.port);
  const port = inputs.queryPort ?? (defaultHolds ? query.port : undefined);
  return port === undefined ? undefined : { protocol: query.protocol, port };
}

/** A Git host that isn't one of {@link GIT_HOSTS}. */
function gitHostProblems(gitHost: string | undefined): { path: string; message: string }[] {
  if (gitHost === undefined || (GIT_HOSTS as readonly string[]).includes(gitHost)) return [];
  const hosts = GIT_HOSTS.map((host) => `\`${host}\``).join(", ");
  return [{ path: "gitHost", message: `must be one of: ${hosts}` }];
}

/** A Docker game's RCON as the core at `coreVersion` takes it: an older one knows no such dialect. */
function dockerRcon(
  { dialect, ...rcon }: NonNullable<NonNullable<Template["game"]>["rcon"]>,
  coreVersion: string | undefined,
): NonNullable<Extract<DeclaredGame, { console: "attach" | "linuxgsm" | "rcon" }>["rcon"]> {
  if (dialect === undefined) return rcon;
  const { protocol, since } = GAME_RCON_DIALECTS[dialect];
  return coreAtLeast(coreVersion, since) ? { ...rcon, protocol, dialect } : rcon;
}

/** {@link Generation.gameAgent}, only when there is something in it. `overRcon`: commands too. */
function gameAgent(
  query: Required<GameQuery> | undefined,
  rcon?: GameAgentRcon,
  overRcon = false,
): Pick<Generation, "gameAgent"> {
  if (query === undefined && rcon === undefined) return {};
  return {
    gameAgent: {
      ...(rcon !== undefined && overRcon && { console: "rcon" as const }),
      ...(query !== undefined && { query }),
      ...(rcon !== undefined && { rcon }),
    },
  };
}

/** `inputs` without the SMTP login: its user name goes to the vault, never into a record. */
function withoutLogin(inputs: GenerationInputs): GenerationInputs {
  if (inputs.smtp === undefined) return inputs;
  const { login: _login, ...smtp } = inputs.smtp;
  return { ...inputs, smtp };
}

/** Every placeholder in a starter file naming an image the template lacks, with its line. */
function unknownImages(
  template: Template,
  files: Readonly<Record<string, string>>,
): { path: string; message: string }[] {
  const problems: { path: string; message: string }[] = [];
  for (const path of Object.keys(files).sort()) {
    for (const [index, line] of (files[path] ?? "").split(/\r?\n/).entries()) {
      for (const [, name = ""] of line.matchAll(IMAGE_PLACEHOLDERS)) {
        if (Object.hasOwn(template.images, name)) continue;
        problems.push({
          path: `files/${path}`,
          message: `line ${index + 1}: names the image \`${name}\`, which the template's \`images\` lacks`,
        });
      }
    }
  }
  return problems;
}

/** The starter files with every placeholder pinned and LF line ends, plus a `Dockerfile` if none. */
function starterFiles(
  template: Template,
  files: Readonly<Record<string, string>>,
): Record<string, string> {
  const pin = (text: string) =>
    text.replace(/\r\n?/g, "\n").replace(IMAGE_PLACEHOLDERS, (placeholder, name: string) => {
      // Every name is one of the template's images: `unknownImages` refused the rest.
      const image = Object.hasOwn(template.images, name) ? template.images[name] : undefined;
      return image === undefined ? placeholder : `${image.repository}@${image.digest}`;
    });
  const entries = Object.keys(files).map((path) => [path, pin(files[path] ?? "")]);
  if (!Object.hasOwn(files, "Dockerfile")) {
    entries.push(["Dockerfile", pin(defaultDockerfile(template))]);
  }
  return Object.fromEntries(entries);
}

/**
 * Any non-secret setting or SMTP variable whose name looks like a credential: generation refuses
 * to put such a name into plaintext `variables`, even if `template` was not validated first.
 */
function credentialVariables(template: Template): { path: string; message: string }[] {
  const problems: { path: string; message: string }[] = [];
  const advice =
    "looks like a credential: declare it under `secrets`, which the vault fills, instead of `settings`";
  for (const [i, setting] of (template.settings ?? []).entries()) {
    for (const field of ["key", "env"] as const) {
      if (isCredentialName(setting[field] ?? "")) {
        problems.push({ path: `settings[${i}].${field}`, message: advice });
      }
    }
  }
  if (template.smtp !== undefined) {
    for (const field of ["host", "port", "tls", "from"] as const) {
      if (isCredentialName(template.smtp.env[field])) {
        problems.push({
          path: `smtp.env.${field}`,
          message:
            "looks like a credential: non-secret SMTP variables must not hold credential names",
        });
      }
    }
  }
  return problems;
}

/** The declared app's variables and the values of the non-secret ones. */
function environment(
  template: Template,
  inputs: GenerationInputs,
): { env: DeclaredVariable[]; variables: Record<string, string> } {
  const env: DeclaredVariable[] = [];
  const variables: [string, string][] = [];
  const user = (name: string, value: string | undefined) => {
    env.push({ name, secret: false, ...(value === undefined && { optional: true }) });
    if (value !== undefined) variables.push([name, value]);
  };

  for (const setting of template.settings ?? []) {
    // A switch that only opens a port ({@link withOpenedPorts}).
    if (setting.env === undefined) continue;
    const value = Object.hasOwn(inputs.settings, setting.key)
      ? inputs.settings[setting.key]
      : (filledFromDomain(setting, inputs.domain) ?? setting.default);
    user(setting.env, value === undefined ? undefined : String(value));
  }
  for (const secret of template.secrets ?? []) {
    // Only an optional one says so, so another template's output, and its hash, stay as they were.
    env.push({ name: secret.env, secret: true, ...(secret.optional && { optional: true }) });
  }
  const smtp = template.smtp;
  if (smtp !== undefined && inputs.smtp !== undefined) {
    user(smtp.env.host, inputs.smtp.host);
    user(smtp.env.port, String(inputs.smtp.port));
    user(smtp.env.tls, smtp.tlsValues[inputs.smtp.tls]);
    user(smtp.env.from, inputs.smtp.from);
    // The login's user name may be an API token, so it is a secret like the password: both go to
    // the vault. They are listed whether or not the inputs have a login, so a record, which keeps
    // no login, regenerates to the same bytes.
    for (const name of [smtp.env.username, smtp.env.password]) {
      if (name !== undefined) env.push({ name, secret: true, optional: true });
    }
  }
  return { env, variables: Object.fromEntries(variables) };
}

/** The check of an app without `web`: the template's, or `process` when the core lacks its kind. */
function declaredHealthCheck(
  check: Template["healthCheck"],
  on: Parts["on"],
): NonNullable<NonNullable<DeclaredApp["app"]>["healthCheck"]> {
  if (check?.kind === "linuxgsm") return on.gameHealth ? { ...check } : { kind: "process" };
  if (check === undefined || (check.startPeriodSeconds !== undefined && !on.healthStart)) {
    return { kind: "process" };
  }
  // `kind` first, as always: the file's bytes are hashed.
  const { kind: _, ...command } = check;
  return { kind: "command", ...command };
}

/** The core's declared app for `template`, its keys in the order of the core's schema. */
function declared(
  template: Template,
  env: DeclaredVariable[],
  written: Parts,
  coreVersion: string | undefined,
): DeclaredApp {
  return {
    schemaVersion: 1,
    app: {
      ...(template.web
        ? { port: template.web.port, healthPath: template.web.healthPath }
        : { healthCheck: declaredHealthCheck(template.healthCheck, written.on) }),
      ...(written.on.single && template.web?.single && { single: template.web.single }),
      ...(written.on.streaming && template.web?.streaming && { streaming: template.web.streaming }),
      ...(written.on.healthTimeout &&
        template.web?.healthTimeoutSeconds !== undefined && {
          healthTimeoutSeconds: template.web.healthTimeoutSeconds,
        }),
      ...(written.appPorts.length > 0 && { publicPorts: written.appPorts }),
      ...(template.releaseCommand !== undefined && { releaseCommand: template.releaseCommand }),
      ...(written.on.ownDatabase &&
        template.dependsOn !== undefined && { dependsOn: [...template.dependsOn] }),
      memoryMb: template.resources.memoryMb.recommended,
      ...(template.web?.maxBodyMb !== undefined && { maxBodyMb: template.web.maxBodyMb }),
      ...(written.capAdd !== undefined && { capAdd: written.capAdd }),
      env,
      build: { builder: "own-dockerfile", runtime: { language: "other" }, probe: "none" },
    },
    processes: {
      workers: (template.workers ?? []).map((worker) => ({
        name: worker.name,
        command: worker.command,
        ...(worker.memoryMb !== undefined && { memoryMb: worker.memoryMb }),
        ...(worker.stopGraceSeconds !== undefined && { stopGraceSeconds: worker.stopGraceSeconds }),
      })),
    },
    services: (template.services ?? []).map((service) => ({
      kind: service.kind,
      memoryMb: service.memoryMb,
      ...(service.options !== undefined && { options: service.options }),
    })),
    ...(written.storage !== undefined && { storage: written.storage }),
    ...(written.companions.length > 0 && { companions: written.companions }),
    ...(written.on.game &&
      template.game !== undefined && {
        game: {
          console: template.game.console,
          ...(template.game.rcon !== undefined &&
            (template.game.rcon.commands === undefined || written.on.rconCommands) && {
              rcon: dockerRcon(template.game.rcon, coreVersion),
            }),
        },
      }),
    ...(written.on.probeRule &&
      template.web?.probeRule !== undefined && { security: { probeRule: template.web.probeRule } }),
  };
}

type Port = NonNullable<Template["ports"]>[number];
type Folder = NonNullable<Template["storage"]>[number];
/** One of a template's `targets`. */
type Target = Template["targets"][number];

/**
 * What generation writes of `template`'s ports, folders and other images for the core at
 * `coreVersion`, and what it leaves for the blockers.
 */
interface Parts {
  /** Whether the core deploys each part at all. */
  on: Record<CorePart, boolean>;
  /** The app's public ports. */
  appPorts: DeclaredPublicPort[];
  /** The app's added capabilities, for a core that takes them. */
  capAdd: NonNullable<DeclaredApp["app"]>["capAdd"];
  /** The kept folders: the app's only one as `storage.files`, or each as a named volume. */
  storage: DeclaredApp["storage"];
  companions: DeclaredCompanion[];
  /** The ports it doesn't write (G3). */
  portsLeft: Port[];
  /** The folders it doesn't write (G4); all of them, beyond one, below the volumes' release. */
  foldersLeft: Folder[];
  /** The images that would each run as a container of their own without a companion (G6). */
  imagesLeft: string[];
}

/**
 * Whether the output of `template` for the core at `coreVersion` depends on where it is deployed, so
 * that {@link generate} needs its `target`.
 */
export function targetMatters(template: Template, coreVersion: string | undefined): boolean {
  return (
    coreDeploys("ownDatabase", coreVersion) &&
    template.targets.includes("portainer") &&
    template.targets.length > 1 &&
    (template.storage ?? []).some((folder) => folder.snapshot === "stopped")
  );
}

/**
 * How a snapshot copies `folder` on `target`, if the template says: the core refuses `stopped` on a
 * Portainer, whose app it can't stop.
 */
function snapshotOn(folder: Folder, target: Target | undefined): Pick<DeclaredVolume, "snapshot"> {
  if (folder.snapshot === undefined) return {};
  return folder.snapshot === "stopped" && target === "portainer"
    ? { snapshot: folder.snapshotOnPortainer ?? "none" }
    : { snapshot: folder.snapshot };
}

/**
 * {@link Parts} of `template` for the core at `coreVersion`. `env` names the declared app's
 * variables: a companion gets only those of its `envFrom`, so not an SMTP setting the app goes
 * without (the core refuses a companion's variable `app.env` lacks).
 */
function parts(
  template: Template,
  files: Readonly<Record<string, string>>,
  coreVersion: string | undefined,
  env?: ReadonlySet<string>,
  target?: Target,
): Parts {
  const on = {
    publicPorts: coreDeploys("publicPorts", coreVersion),
    volumes: coreDeploys("volumes", coreVersion),
    companions: coreDeploys("companions", coreVersion),
    capAdd: coreDeploys("capAdd", coreVersion),
    healthStart: coreDeploys("healthStart", coreVersion),
    gameHealth: coreDeploys("gameHealth", coreVersion),
    game: coreDeploys("game", coreVersion),
    linuxgsm: coreDeploys("linuxgsm", coreVersion),
    gameQuery: coreDeploys("gameQuery", coreVersion),
    gameRcon: coreDeploys("gameRcon", coreVersion),
    rconCommands: coreDeploys("rconCommands", coreVersion),
    mailcow: coreDeploys("mailcow", coreVersion),
    single: coreDeploys("single", coreVersion),
    streaming: coreDeploys("streaming", coreVersion),
    probeRule: coreDeploys("probeRule", coreVersion),
    healthTimeout: coreDeploys("healthTimeout", coreVersion),
    ownDatabase: coreDeploys("ownDatabase", coreVersion),
  };
  const listed = on.companions ? (template.companions ?? []) : [];
  const companions = new Set(listed.map((companion) => companion.image));
  const runs = (image = "app") => image === "app" || companions.has(image);

  const ports = (template.ports ?? []).filter((port) => on.publicPorts && runs(port.image));
  const portsOf = (image: string) =>
    ports
      .filter((port) => (port.image ?? "app") === image)
      .map(({ port, protocol, purpose }) => ({ port, protocol, purpose }));

  const storage = template.storage ?? [];
  // Below the volumes' release, the first folder only, as `storage.files`, whoever keeps it.
  const kept = on.volumes ? storage.filter((folder) => runs(folder.image)) : storage.slice(0, 1);
  // Never by `snapshot`: `storage.files` and a named volume are two Docker volumes, and the core copies
  // nothing between them.
  const asVolumes =
    on.volumes && (kept.length > 1 || kept.some((folder) => (folder.image ?? "app") !== "app"));
  const names = volumeNames(kept.map((folder) => folder.path));
  // The template's schema holds every folder inside its `workdir`.
  const dirOf = (folder: Folder) => relativeToWorkdir(template.workdir ?? "/", folder.path) ?? "";
  const snapshotOf = (folder: Folder) => (on.ownDatabase ? snapshotOn(folder, target) : {});
  const [first] = kept;
  const written: DeclaredApp["storage"] = asVolumes
    ? {
        volumes: kept.map((folder, i) => ({
          name: names[i] ?? "",
          dir: dirOf(folder),
          purpose: folder.purpose,
          ...snapshotOf(folder),
        })),
      }
    : first && { files: { dir: dirOf(first), ...snapshotOf(first) } };
  const mountsOf = (image: string) =>
    asVolumes
      ? kept.flatMap((folder, i) =>
          folder.image === image ? [{ volume: names[i] ?? "", target: folder.path }] : [],
        )
      : [];

  return {
    on,
    appPorts: portsOf("app"),
    // An older core's declared app has no such field and refuses the whole file with it.
    capAdd: on.capAdd && template.app ? [...template.app.capAdd] : undefined,
    storage: written,
    companions: listed.map((companion) => {
      const mounts = mountsOf(companion.image);
      const published = portsOf(companion.image);
      const envFrom = (companion.envFrom ?? []).filter((name) => env?.has(name) ?? true);
      return {
        name: companion.image,
        // The template's schema holds every companion's image to one of `images`.
        image: template.images[companion.image] as ImagePin,
        memoryMb: companion.memoryMb,
        // Only a companion carries these, so only a core that runs companions (0.2.15) gets them.
        ...(companion.user !== undefined && { user: companion.user }),
        ...(companion.command !== undefined && { command: [...companion.command] }),
        ...(envFrom.length > 0 && { envFrom }),
        ...(on.ownDatabase &&
          companion.shmSizeMb !== undefined && { shmSizeMb: companion.shmSizeMb }),
        ...(mounts.length > 0 && { volumes: mounts }),
        ...(published.length > 0 && { publicPorts: published }),
      };
    }),
    portsLeft: (template.ports ?? []).filter((port) => !ports.includes(port)),
    foldersLeft: storage.filter((folder) => !kept.includes(folder)),
    imagesLeft: separateImages(template, files).filter((image) => !companions.has(image)),
  };
}

/**
 * A volume name for each of `paths` (the core's `StorageVolumeNameSchema`): the folder's last part
 * as lower-case letters, digits and hyphens, then its last two parts, then a number, the first one
 * that is free and not `sqlite` or `files`.
 */
function volumeNames(paths: string[]): string[] {
  const used = new Set(["sqlite", "files"]);
  const slug = (parts: string[]) => {
    const text = parts
      .join("-")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return (/^[a-z]/.test(text) ? text : `v-${text}`).slice(0, 31).replace(/-+$/, "");
  };
  return paths.map((path) => {
    const segments = path.split("/").filter((part) => part !== "");
    const first = slug(segments.slice(-1));
    const candidates = [first, slug(segments.slice(-2))];
    for (let n = 2; candidates.every((name) => used.has(name)); n++) {
      candidates.push(`${first.slice(0, 28)}-${n}`);
    }
    const name = candidates.find((candidate) => !used.has(candidate)) ?? first;
    used.add(name);
    return name;
  });
}

/**
 * The images other than `app` that would each run as a container of their own. An image runs
 * inside the app's image only when the root Dockerfile generation emits builds with it: on a
 * `FROM` line, or as a `--from=` or mount `from=` value. A mention anywhere else (a compose file,
 * another Dockerfile, a comment, a `RUN` line) means a container of its own.
 */
function separateImages(template: Template, files: Readonly<Record<string, string>>): string[] {
  const dockerfile = Object.hasOwn(files, "Dockerfile")
    ? (files.Dockerfile ?? "")
    : defaultDockerfile(template);
  const used = new Set<string>();
  for (const { text } of instructions(dockerfile.split(/\r?\n/))) {
    const pattern = /^FROM\s/i.test(text) ? IMAGE_PLACEHOLDERS : FROM_OPTION_IMAGE;
    for (const [, name = ""] of text.matchAll(pattern)) used.add(name);
  }
  return Object.keys(template.images)
    .filter((name) => name !== "app" && !used.has(name))
    .sort();
}

/**
 * What the core at `coreVersion` can't deploy of `template`, by code, as {@link generate} reports
 * it. Without a version, or with a malformed one, it is what every core since 0.2.14 can't.
 */
export function blockers(
  template: Template,
  files: Readonly<Record<string, string>>,
  options: { coreVersion?: string } = {},
): Blocker[] {
  if (templateRuntime(template) === "linuxgsm") {
    // Bare-metal LinuxGSM only requires Core >= 0.2.16 (which already includes publicPorts and
    // gameServer) and rejects Docker-only services/companions, so G9 is its only possible blocker.
    if (!coreDeploys("linuxgsm", options.coreVersion)) {
      return [
        {
          code: "G9",
          message: `Bare-metal LinuxGSM game servers need OpsCrew ${CORE_DEPLOYS.linuxgsm}; a later release will deploy it.`,
        },
      ];
    }
    return [];
  }
  if (templateRuntime(template) === "mailcow") {
    if (!coreDeploys("mailcow", options.coreVersion)) {
      return [
        {
          code: "G10",
          message: `Deploying mailcow on a server of its own needs OpsCrew ${CORE_DEPLOYS.mailcow}; a later release will deploy it.`,
        },
      ];
    }
    return [];
  }
  return blockersOf(template, parts(template, files, options.coreVersion));
}

/** Generates a dedicated mailcow template (`runtime: "mailcow"`), emitting no Dockerfile. */
function generateMailcow(
  template: Template,
  files: Readonly<Record<string, string>>,
  inputs: unknown,
  catalog: { commit: string; coreVersion?: string; gitHost?: GitHost },
): GenerationResult {
  const parsed = inputsSchemaFor(template).safeParse(inputs);
  const problems: { path: string; message: string }[] = [
    ...(parsed.error?.issues ?? []).map((issue) => ({
      path: fieldName(issue.path),
      message: issue.message,
    })),
    ...(catalog.coreVersion === undefined || CORE_VERSION.test(catalog.coreVersion)
      ? []
      : [
          {
            path: "coreVersion",
            message: "must be an OpsCrew release's version such as `0.2.18`",
          },
        ]),
    ...gitHostProblems(catalog.gitHost),
  ];
  if (!parsed.success || problems.length > 0) return { ok: false, problems };
  const given = parsed.data;
  const mailcow = given.mailcow;
  if (mailcow === undefined) {
    return {
      ok: false,
      problems: [
        {
          path: "mailcow",
          message:
            "is required for mailcow templates: provide `hostname`, `domain`, and `timezone`",
        },
      ],
    };
  }

  const declared: DeclaredMailServer = {
    schemaVersion: 1,
    mailServer: {
      runtime: "mailcow",
      hostname: mailcow.hostname,
      domain: mailcow.domain,
      timezone: mailcow.timezone,
    },
  };

  const outFiles: Record<string, string> = Object.create(null);
  for (const path of Object.keys(files).sort()) {
    if (path.toLowerCase() === "dockerfile") continue;
    outFiles[path] = (files[path] ?? "").replace(/\r\n?/g, "\n");
  }
  if (!Object.hasOwn(outFiles, "README.md")) {
    outFiles["README.md"] = [
      `# ${template.name} (${mailcow.hostname})`,
      "",
      `Dedicated mailcow mail server for **${mailcow.domain}** at \`${mailcow.hostname}\` (time zone \`${mailcow.timezone}\`), installed by OpsCrew using mailcow's own pinned installer.`,
      "",
      "## Before you deploy",
      "",
      "- **A server of its own:** mailcow runs no other apps or containers beside it, because three of its containers can control the whole server.",
      "- **Memory:** at least 6 GB of memory (8 GB recommended for 5 to 10 users) and 1 GB of swap.",
      "- **Disk:** at least 20 GB of free disk before any mail.",
      "- **Outgoing port 25 and reverse DNS:** check outgoing TCP port 25 with your provider before creating the server — some providers keep port 25 closed until you ask, and some never open it. Set reverse DNS (PTR) on the server's address to " +
        `\`${mailcow.hostname}\`. Even when everything is set up, mail delivery isn't guaranteed because receiving mail servers judge your IP's reputation.`,
      "",
      "## First login",
      "",
      `After provisioning, open \`https://${mailcow.hostname}/admin\` and sign in as \`admin\` using the \`adminPassword\` from \`mailcow_secrets.json\` (or your encrypted recovery copy). Add mailboxes and further mail domains on mailcow's own web page.`,
      "",
    ].join("\n");
  }
  outFiles[DECLARED_FILE] = stringify(declared, { lineWidth: 0 }).replace(/\r\n?/g, "\n");

  for (const [path, text] of Object.entries(outFiles)) {
    if (findSecretShapes(text).length > 0) {
      return {
        ok: false,
        problems: [
          {
            path,
            message: "Generated output contained a secret-shaped literal and was refused.",
          },
        ],
      };
    }
  }

  const output: Omit<Generation, "sha256"> = {
    source: { commit: catalog.commit, template: template.id, version: template.version },
    files: outFiles,
    declared,
    variables: {},
    generatedSecrets: [],
    blockers: blockers(template, files, { coreVersion: catalog.coreVersion }),
    requirements: {
      ...(template.ports && { ports: template.ports }),
      ...(template.mail && { mail: template.mail }),
      resources: template.resources,
      ...(template.provides && { provides: template.provides }),
    },
    pins: template.images,
    inputsRecorded: withoutLogin(given),
  };

  const canonical = sortKeys(output) as Omit<Generation, "sha256">;
  return {
    ok: true,
    generation: { ...canonical, sha256: sha256Hex(JSON.stringify(canonical)) },
  };
}

/** Generates a bare-metal LinuxGSM template (`runtime: "linuxgsm"`), emitting no Dockerfile. */
function generateLinuxGsm(
  template: Template,
  files: Readonly<Record<string, string>>,
  inputs: unknown,
  catalog: { commit: string; coreVersion?: string; gitHost?: GitHost },
): GenerationResult {
  const parsed = inputsSchemaFor(template).safeParse(inputs);
  const problems: { path: string; message: string }[] = [
    ...(parsed.error?.issues ?? []).map((issue) => ({
      path: fieldName(issue.path),
      message: issue.message,
    })),
    ...credentialVariables(template),
    ...(catalog.coreVersion === undefined || CORE_VERSION.test(catalog.coreVersion)
      ? []
      : [
          {
            path: "coreVersion",
            message: "must be an OpsCrew release's version such as `0.2.16`",
          },
        ]),
    ...gitHostProblems(catalog.gitHost),
  ];
  if (!parsed.success || problems.length > 0) return { ok: false, problems };
  const given = parsed.data;
  const lgsm = given.linuxgsm;
  if (lgsm === undefined) {
    return {
      ok: false,
      problems: [{ path: "linuxgsm", message: "is required for bare-metal LinuxGSM templates." }],
    };
  }

  const serverScript = `${lgsm.shortname.replace(/[^a-z0-9]/g, "")}server`;
  if (!SERVER_SCRIPT_RE.test(serverScript)) {
    return {
      ok: false,
      problems: [
        {
          path: "linuxgsm.shortname",
          message: `Derived LinuxGSM serverScript "${serverScript}" is invalid.`,
        },
      ],
    };
  }

  const { env, variables } = environment(template, given);
  const effectiveMemoryMb = lgsm.memoryMb ?? template.resources.memoryMb.recommended;
  const consoleMode = lgsm.console ?? defaultLinuxGsmConsole(template);
  const limits = gitHostLimits(template, catalog.gitHost ?? "github");
  const agentConsole = coreDeploys("gameRcon", catalog.coreVersion);
  const consoleRcon =
    consoleMode === "rcon" ? nativeRconGame(lgsm.shortname, catalog.coreVersion) : undefined;
  if (consoleMode === "rcon") {
    const problem = agentConsole
      ? nativeConsoleProblem(lgsm, consoleRcon, limits)
      : sharedPortProblem(lgsm);
    if (problem !== undefined) return { ok: false, problems: [problem] };
  }
  const rconPasswordVar = template.game?.rcon?.passwordVar ?? DEFAULT_RCON_PASSWORD_VAR;

  if (lgsm.rconPort !== undefined) {
    if (
      !RCON_PASSWORD_VAR_RE.test(rconPasswordVar) ||
      RESERVED_ENV_PREFIXES.some((prefix) => rconPasswordVar.startsWith(prefix))
    ) {
      return {
        ok: false,
        problems: [
          {
            path: "game.rcon.passwordVar",
            message: `RCON password variable "${rconPasswordVar}" must match /^[A-Z][A-Z0-9_]{0,63}$/ and not start with OPSCREW_ or COMPOSE_.`,
          },
        ],
      };
    }
    if (!isCredentialName(rconPasswordVar)) {
      return {
        ok: false,
        problems: [
          {
            path: "game.rcon.passwordVar",
            message: `RCON password variable "${rconPasswordVar}" must name a credential (such as RCON_PASSWORD).`,
          },
        ],
      };
    }
    const secretEnvs = new Set((template.secrets ?? []).map((s) => s.env));
    if (secretEnvs.has(rconPasswordVar) || env.some((v) => v.name === rconPasswordVar)) {
      return {
        ok: false,
        problems: [
          {
            path: "game.rcon.passwordVar",
            message: `RCON password variable "${rconPasswordVar}" collides with a declared template variable or secret; OpsCrew generates RCON's password in it.`,
          },
        ],
      };
    }
  }

  const rconBinding =
    consoleMode === "rcon" && !agentConsole && lgsm.rconPort !== undefined
      ? { host: LOOPBACK_RCON_HOST, port: lgsm.rconPort, passwordVar: rconPasswordVar }
      : undefined;
  // With either console the plan may add controls over the game's players, which need the dialect.
  const own = nativeRconDialect(lgsm.shortname);
  const dialect =
    own !== undefined && coreAtLeast(catalog.coreVersion, GAME_RCON_DIALECTS[own].since)
      ? own
      : undefined;
  if (consoleMode === "linuxgsm" && dialect !== undefined && lgsm.rconPort !== undefined) {
    const game = nativeRconGame(lgsm.shortname, catalog.coreVersion);
    const problem = game && rconPortProblem(lgsm, game);
    if (problem !== undefined) return { ok: false, problems: [problem] };
  }
  const protocol =
    dialect !== undefined
      ? GAME_RCON_DIALECTS[dialect].protocol
      : (consoleRcon?.protocol as GameRconProtocol | undefined);
  const agentRcon: GameAgentRcon | undefined =
    limits.length === 0 && lgsm.rconPort !== undefined && protocol !== undefined && agentConsole
      ? {
          protocol,
          ...(dialect !== undefined && { dialect }),
          port: lgsm.rconPort,
          passwordVar: rconPasswordVar,
        }
      : undefined;

  const normalizedPorts: DeclaredPublicPort[] = lgsm.ports.map(({ port, protocol, purpose }) => ({
    port,
    protocol,
    purpose: purpose.trim(),
  }));

  const appSlug =
    lgsm.appSlug ?? deriveLinuxGsmAppSlug(lgsm.shortname, given.settings["agent-server-id"]);
  if (appSlug === undefined) {
    return {
      ok: false,
      problems: [
        {
          path: "linuxgsm.appSlug",
          message:
            "is required when `settings.agent-server-id` is absent so each server instance gets its own `/srv/gamesrv/<appSlug>` directory; provide `appSlug`",
        },
      ],
    };
  }
  const aptPackages =
    lgsm.aptPackages !== undefined && lgsm.aptPackages.length > 0
      ? [...lgsm.aptPackages].sort()
      : undefined;
  const onPublicPorts = coreDeploys("publicPorts", catalog.coreVersion);
  const onLinuxGsm = coreDeploys("linuxgsm", catalog.coreVersion);

  const declaredApp: DeclaredApp = {
    schemaVersion: 1,
    app: {
      healthCheck: { kind: "process" },
      ...(onPublicPorts && { publicPorts: normalizedPorts }),
      memoryMb: effectiveMemoryMb,
      env,
    },
    processes: { workers: [] },
    services: [],
    // No `storage`: the core keeps the game's files in a folder it names after the app, and refuses
    // an absolute folder in an app without a Dockerfile of its own.
    ...(onLinuxGsm && {
      game: {
        runtime: "linuxgsm",
        linuxgsm: {
          serverScript,
          ...(aptPackages !== undefined && { aptPackages }),
          memoryMb: effectiveMemoryMb,
          ...(lgsm.cpuQuotaPercent !== undefined && { cpuQuotaPercent: lgsm.cpuQuotaPercent }),
        },
        ...(consoleRcon === undefined && { console: consoleMode }),
        ...(rconBinding !== undefined && {
          rcon: { port: rconBinding.port, passwordVar: rconBinding.passwordVar },
        }),
      },
    }),
  };

  const outFiles: Record<string, string> = Object.create(null);
  for (const path of Object.keys(files).sort()) {
    if (path.toLowerCase() === "dockerfile") continue;
    outFiles[path] = (files[path] ?? "").replace(/\r\n?/g, "\n");
  }
  if (!Object.hasOwn(outFiles, "README.md")) {
    outFiles["README.md"] = [
      `# ${template.name} (${lgsm.shortname})`,
      "",
      `Bare-metal LinuxGSM dedicated server (\`./${serverScript}\`), managed by OpsCrew and GameSrv.`,
      "",
      `- **Runtime:** Bare metal (\`linuxgsm\`)`,
      `- **Data directory:** \`${BARE_METAL_STORAGE_DIR}/<app>\`, with the app's name in \`opscrew/plan.yaml\``,
      `- **Memory limit:** ${effectiveMemoryMb} MB`,
      "",
    ].join("\n");
  }
  outFiles[DECLARED_FILE] = stringify(declaredApp, { lineWidth: 0 }).replace(/\r\n?/g, "\n");

  for (const [path, text] of Object.entries(outFiles)) {
    if (findSecretShapes(text).length > 0) {
      return {
        ok: false,
        problems: [
          {
            path,
            message: "Generated output contained a secret-shaped literal and was refused.",
          },
        ],
      };
    }
  }

  const generatedSecrets = [
    ...new Set([
      ...(template.secrets ?? [])
        .filter((secret) => secret.source === "generated")
        .map((secret) => secret.env),
      // From core 0.2.18 the core makes RCON's password itself, so nobody else ever holds it.
      ...(rconBinding !== undefined ? [rconPasswordVar] : []),
    ]),
  ].sort();

  const agentSecrets = (template.secrets ?? [])
    .flatMap(({ source, env: varName, module }) =>
      source === "agent" && module !== undefined ? [{ env: varName, module }] : [],
    )
    .sort((a, b) => (a.env < b.env ? -1 : 1));

  const baseInputs = withoutLogin(given);
  const recordedInputs: GenerationInputs =
    baseInputs.linuxgsm?.aptPackages !== undefined
      ? {
          ...baseInputs,
          linuxgsm: {
            ...baseInputs.linuxgsm,
            aptPackages: [...baseInputs.linuxgsm.aptPackages].sort(),
          },
        }
      : baseInputs;

  const output: Omit<Generation, "sha256"> = {
    source: { commit: catalog.commit, template: template.id, version: template.version },
    files: outFiles,
    declared: declaredApp,
    variables,
    generatedSecrets,
    ...(agentSecrets.length > 0 && { agentSecrets }),
    ...(limits.length > 0
      ? { gitHostLimits: limits }
      : gameAgent(
          agentQuery(template, given, catalog.coreVersion),
          agentRcon,
          consoleMode === "rcon",
        )),
    blockers: blockers(template, files, { coreVersion: catalog.coreVersion }),
    requirements: {
      ports: normalizedPorts,
      resources: {
        memoryMb: {
          minimum: template.resources.memoryMb.minimum,
          recommended: effectiveMemoryMb,
        },
        diskGb: template.resources.diskGb,
      },
    },
    pins: template.images,
    inputsRecorded: recordedInputs,
  };

  const canonical = sortKeys(output) as Omit<Generation, "sha256">;
  return {
    ok: true,
    generation: { ...canonical, sha256: sha256Hex(JSON.stringify(canonical)) },
  };
}

/** Why the core at 0.2.18 or later wouldn't take `console: rcon` for this server, if it wouldn't. */
function nativeConsoleProblem(
  lgsm: NonNullable<GenerationInputs["linuxgsm"]>,
  game: CoreRconGame | undefined,
  limits: readonly string[],
): { path: string; message: string } | undefined {
  const back =
    'Set `console: "linuxgsm"`, and remove `rconPort` unless OpsCrew has controls over this game\'s players.';
  if (game === undefined) {
    return {
      path: "linuxgsm.console",
      message: `is \`rcon\`, but OpsCrew doesn't set up this game's RCON on a server without Docker. ${nativeRconRefusal(lgsm.shortname)} ${back}`,
    };
  }
  if (limits.length > 0) {
    return {
      path: "linuxgsm.console",
      message: `is \`rcon\`, which goes through the game's agent, and OpsCrew can't reach that on this Git host. ${back}`,
    };
  }
  return rconPortProblem(lgsm, game);
}

/** Why the server's RCON port isn't where `game` answers, if it isn't. */
function rconPortProblem(
  lgsm: NonNullable<GenerationInputs["linuxgsm"]>,
  game: CoreRconGame,
): { path: string; message: string } | undefined {
  if (game.port === "own") return undefined;
  // Players reach the game itself over UDP; a console on the public port has a protocol of its own.
  const played =
    game.port === "public" ? GAME_RCON_TRANSPORTS[game.protocol as GameRconProtocol] : "udp";
  const numbers = lgsm.ports.flatMap((p) => (p.protocol === played ? [p.port] : []));
  if (!numbers.some((port) => port === lgsm.rconPort)) {
    return {
      path: "linuxgsm.rconPort",
      message: `must be the game's own port, one of the public ${played.toUpperCase()} ports under \`ports\`: this game answers RCON on that number.`,
    };
  }
  // Nothing says which of several UDP ports is the game's, so none may have its TCP twin public.
  const twin = lgsm.ports.findIndex((p) => p.protocol === "tcp" && numbers.includes(p.port));
  if (game.port === "game" && twin !== -1) {
    return {
      path: `linuxgsm.ports[${twin}].port`,
      message: `is public over TCP and UDP. This game answers RCON on TCP at the number of its own UDP port, so make ${lgsm.ports[twin]?.port} public for UDP alone.`,
    };
  }
  return undefined;
}

/** Below core 0.2.18, a public port with RCON's number is refused whatever the game. */
function sharedPortProblem(
  lgsm: NonNullable<GenerationInputs["linuxgsm"]>,
): { path: string; message: string } | undefined {
  if (!lgsm.ports.some((p) => p.port === lgsm.rconPort)) return undefined;
  return {
    path: "linuxgsm.rconPort",
    message: `is a public port too, which OpsCrew takes for this game only from ${CORE_DEPLOYS.gameRcon}; give RCON a private port of its own.`,
  };
}

/** The blockers of what {@link parts} left; `switches` are the settings that opened some of its ports. */
function blockersOf(
  template: Template,
  left: Parts,
  switches: readonly PortSwitch[] = [],
): Blocker[] {
  const found: Blocker[] = [];
  const neither = "belong to images that run as neither";
  if (left.portsLeft.length > 0) {
    const list = left.portsLeft
      .map((p) => `${p.port}/${p.protocol} (${p.purpose.replace(/\.$/, "")})`)
      .join(", ");
    found.push({
      code: "G3",
      message: left.on.publicPorts
        ? `The core publishes a port only from the app's container or a companion; this template's ${list} ${neither}.`
        : `The core's plan serves one HTTP port behind the edge and publishes no other public port, TCP or UDP; this template needs ${list}.`,
    });
  }
  const published = [
    ...left.appPorts,
    ...left.companions.flatMap((companion) => companion.publicPorts ?? []),
  ];
  const refused = template.targets.filter((target) => PUBLIC_PORTS_REFUSED_ON.includes(target));
  if (left.portsLeft.length === 0 && published.length > 0 && refused.length > 0) {
    const list = published.map((p) => `${p.port}/${p.protocol}`).join(", ");
    const rule =
      "The core opens no public port on Portainer without a Docker Swarm, whose stack publishes only the web address";
    // Every port may be one the member opened, and may close again.
    const optional = switches.length === published.length;
    const names = switches.map(({ label }) => `“${label}”`).join(" and ");
    found.push({
      code: "G3",
      message: optional
        ? `${rule}. ${names} need${switches.length > 1 ? "" : "s"} ${list}: turn ${switches.length > 1 ? "them" : "it"} off to use Portainer.`
        : `${rule}; this template needs ${list}, so it isn't offered on Portainer.`,
      targets: refused,
    });
  }
  const storage = template.storage ?? [];
  const paths = (folders: Folder[]) => folders.map((s) => `\`${s.path}\``).join(", ");
  if (!left.on.volumes && storage.length > 1) {
    found.push({
      code: "G4",
      message: `The core's plan keeps one persistent folder per app; this template needs ${storage.length}: ${paths(storage)}.`,
      folders: storage.map((s) => s.path),
    });
  } else if (left.on.volumes && left.foldersLeft.length > 0) {
    found.push({
      code: "G4",
      message: `The core keeps a folder only for the app's container or a companion; this template's ${paths(left.foldersLeft)} ${neither}.`,
      folders: left.foldersLeft.map((s) => s.path),
    });
  }
  const separate = left.imagesLeft;
  if (separate.length > 0) {
    const images = `image${separate.length > 1 ? "s" : ""} ${separate.map((name) => `\`${name}\``).join(", ")}`;
    found.push({
      code: "G6",
      message: left.on.companions
        ? `The core runs another image only as a companion, which the template lists with its memory; this template's other ${images} would each run as a container of its own without one.`
        : `The core's plan runs no container from another image: workers run the app's image and backing services come only from its service catalog; this template's other ${images} would each run as a container of its own.`,
      images: separate,
    });
  }
  if (template.app !== undefined && left.capAdd === undefined) {
    const capabilities = [...template.app.capAdd];
    found.push({
      code: "G8",
      message: `The core gives the app's container back no Linux capability; this template needs ${capabilities.join(", ")}.`,
      capabilities,
    });
  }
  if (template.web?.single && !left.on.single) {
    found.push({
      code: "G11",
      message: `Stopping the old version before the new one starts needs OpsCrew ${CORE_DEPLOYS.single}; an older one could run two copies of this app at once.`,
    });
  }
  return found;
}

/** `value` with every object's keys in sorted order, recursively; `__proto__` stays a plain key. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  const object = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(object)
      .sort()
      .map((key) => [key, sortKeys(object[key])]),
  );
}

/** SHA-256's round constants. */
const K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

/**
 * The SHA-256 of `text`'s UTF-8 bytes, as lower-case hex (FIPS 180-4). Synchronous and without
 * I/O, so generation needs neither `node:crypto` nor the asynchronous Web Crypto API.
 */
export function sha256Hex(text: string): string {
  const data = new TextEncoder().encode(text);
  const blocks = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
  blocks.set(data);
  blocks[data.length] = 0x80;
  const view = new DataView(blocks.buffer);
  view.setUint32(blocks.length - 8, Math.floor(data.length / 0x20000000));
  view.setUint32(blocks.length - 4, (data.length * 8) >>> 0);

  const hash = Uint32Array.from([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const at = (array: Uint32Array, i: number) => array[i] ?? 0;
  for (let offset = 0; offset < blocks.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = at(w, i - 15);
      const b = at(w, i - 2);
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[i] = at(w, i - 16) + s0 + at(w, i - 7) + s1;
    }
    let [a, b, c, d, e, f, g, h] = [...hash] as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    for (let i = 0; i < 64; i++) {
      const t1 =
        (h +
          (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) +
          ((e & f) ^ (~e & g)) +
          at(K, i) +
          at(w, i)) |
        0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    for (const [i, value] of [a, b, c, d, e, f, g, h].entries()) hash[i] = at(hash, i) + value;
  }
  return [...hash].map((word) => word.toString(16).padStart(8, "0")).join("");
}
