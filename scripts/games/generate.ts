/**
 * `pnpm games:generate`: game templates from LinuxGSM's own data plus a curated overlay per game.
 *
 * Reads LinuxGSM's game list (`lgsm/data/serverlist.csv`) at the release tag
 * `overlays/games/LINUXGSM.md` names, and the OCI index digest of each game's image
 * (`ghcr.io/gameservermanagers/gameserver:<shortname>`) from the registry with an anonymous token.
 * Writes `templates/game-<shortname>/` only for the games with an overlay in
 * `overlays/games/<shortname>.yaml`, so it never guesses a port. Fetching is injected: the tests
 * run on fixtures.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Document, isMap, isScalar, parse, type Scalar } from "yaml";
import { z } from "zod";
import {
  fieldName,
  GAME_CONSOLES_CATALOG_FILE,
  GAME_CONTROLS_CATALOG_FILE,
  GAME_SETTINGS_CATALOG_FILE,
  type GameConsoles,
  GameConsolesSchema,
  GameControlCatalogSchema,
  type GameControlDescriptor,
  type GameQueryFact,
  type GameSettings,
  GameSettingsSchema,
  gameControlContextFor,
  gameHasZeroId,
  resolveGameControls,
} from "../../schema/src/index";
import { hasSourceBesidesLinuxGsm, type Overlay, OverlaySchema } from "./overlay";

/** The subset of `fetch` the generator uses, so a test can stand in for it. */
export type Fetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string> },
) => Promise<Response>;

/** The file naming LinuxGSM's release tag, and the overlays' folder. */
export const LINUXGSM_FILE = "overlays/games/LINUXGSM.md";
export const OVERLAY_DIR = "overlays/games";

/**
 * The entrypoint every game template starts through, copied as it is into its starter files: it
 * runs LinuxGSM's update once for each new update request, installs the game at its first start,
 * runs GameSrv's mod install script, then hands over to LinuxGSM's own.
 */
export const ENTRYPOINT_FILE = "scripts/games/opscrew-game-entrypoint.sh";
const ENTRYPOINT_NAME = "opscrew-game-entrypoint.sh";
/** What every Bash script in the image runs first, LinuxGSM's own among them. */
const bashEnvLines = (rcon: boolean) => [
  `RUN echo 'unset GAMESRV_AGENT_TOKEN${rcon ? ` ${RCON_PASSWORD_VAR}` : ""}' > /usr/local/lib/opscrew-bash-env.sh`,
  "ENV BASH_ENV=/usr/local/lib/opscrew-bash-env.sh",
];

/**
 * A game's own start step, `<shortname>.sh` in this folder, when it needs one (such as FiveM's,
 * which hands the server its license key from the vault): copied as it is into that game's
 * starter files, it runs first and then hands over to the shared entrypoint.
 */
export const START_STEP_DIR = "scripts/games/start-steps";
const START_STEP_NAME = "opscrew-game-start-step.sh";

/**
 * The game agent, copied as it is into every game template and run as its worker `agent`: the
 * agent's build, vendored byte for byte and pinned by its SHA-256 (the game templates' test).
 */
export const AGENT_FILE = "scripts/games/opscrew-game-agent.mjs";
const AGENT_NAME = "opscrew-game-agent.mjs";

/** Where a game's image keeps the agent and the Node.js binary it runs on, owned by root. */
const AGENT_DIR = "/opt/opscrew-game-agent";

/** The worker's command, plain words, so the core runs it in exec form in place of the image's CMD. */
export const AGENT_COMMAND = `${AGENT_DIR}/node ${AGENT_DIR}/${AGENT_NAME}`;

/**
 * GameSrv's mod install script: a starter file at the repository's root, beside the Dockerfile,
 * which bakes it into the image at {@link MODS_SCRIPT_PATH}, owned by root and outside `/data`.
 * The shared entrypoint runs it at each start of the game, as the game's user.
 */
const MODS_SCRIPT_NAME = "gamesrv-mods.sh";
const MODS_SCRIPT_PATH = "/opt/gamesrv/mods.sh";

/**
 * The starter mod install script of the game `gameId`: it installs nothing and writes nothing.
 * GameSrv replaces it, with the game's `mods.yaml`, when a member pins a mod.
 */
export function starterModsScript(gameId: string): string {
  return [
    "#!/bin/sh",
    `# GameSrv replaces this file: the mod install script for ${gameId}. No mod is pinned yet, so it`,
    "# installs nothing and writes nothing. When a member pins a mod in GameSrv, GameSrv writes this",
    `# file again, with opscrew/game/${gameId}/mods.yaml, in a pull request to this repository.`,
    "# The game's container runs it at every start of the game, before the server starts, as the",
    "# game's user. Change the mods in GameSrv, not here.",
    "exit 0",
    "",
  ].join("\n");
}

/** The worker's memory in MB, the template's own judgement: one small Node process. */
const AGENT_MEMORY_MB = 128;

/**
 * The official Node.js image the Dockerfile copies the agent's Node binary from, pinned by its
 * index digest (read from the registry on 2026-12-09), as the catalog's other Node-run agent is.
 */
export const NODE_IMAGE = {
  repository: "docker.io/library/node",
  tag: "26.14.0-trixie-slim",
  digest: "sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389",
} as const;

/** The core's guide and change the game agent's worker relies on, at the commit they were read. */
const CORE = "https://github.com/opscrew-hub/opscrew";
const CORE_COMMIT = "997e262e3baef514370e9e2ad8462ccb8cce6c68";
/** The commit the core's guide on which pushes deploy was read at (2026-12-10). */
const CORE_DEPLOYS_COMMIT = "ebe17a77346e02369fd2e4e83410f421d8f58a83";
/** The core's v0.2.15 release commit recording the console decision, its relay and declared precedence (ADR 0043). */
const CORE_CONSOLE_COMMIT = "97485c95077af6b3e2b9d81dc89bce53358b1fe7";

/** The core's guide on `healthCheck.kind: linuxgsm` (0.2.18), with its limit of two hours. */
const CORE_HEALTH_COMMIT = "c556bf7d7d9814b89fd616deb0367fbf95dc3865";

/** The core's guide on a LinuxGSM image's answers over RCON (`game.rcon.commands`, 0.2.18). */
const CORE_ANSWERS_COMMIT = "dcd800607228ef4b5717bd7261f9e69c4ffe6e83";
/**
 * The variable OpsCrew generates RCON's password in, which the start-up script reads. A game whose
 * own start step gives it the password has another one, a secret of the template.
 */
const RCON_PASSWORD_VAR = "RCON_PASSWORD";

/** LinuxGSM's base image's scripts, at the commit they were read. */
const LINUXGSM_BASE =
  "https://github.com/GameServerManagers/docker-linuxgsm/blob/4addc532d418f03e93b6620de1f17a069bb3a6ea";

/** The sample inputs' values of the agent's two settings GameSrv fills in. */
const SAMPLE_AGENT_URL = "https://dashboard.example.com/m/gamesrv";
const SAMPLE_SERVER_ID = "00000000-0000-4000-8000-000000000000";

/** LinuxGSM's images: one rolling tag per game, named by its shortname. */
export const IMAGE_REPOSITORY = "ghcr.io/gameservermanagers/gameserver";
const REGISTRY = "https://ghcr.io";
const REGISTRY_PATH = "gameservermanagers/gameserver";

/** GameSrv's Day-2 actions, each a `gamesrv.<action>` and allowed by its standing bounds. */
export const GAME_ACTIONS = [
  "start",
  "stop",
  "restart",
  "update",
  "backup",
  "command",
  "config",
] as const;

/**
 * The shared actions a LinuxGSM game takes. No `rollback`: a game's update changes its saves in
 * place, so an older build may not read them.
 */
const SHARED_GAME_ACTIONS = ["deploy", "upgrade", "logs", "restore", "destroy"] as const;

/** The columns of LinuxGSM's `serverlist.csv`. */
const SERVERLIST_HEADER = "shortname,gameservername,gamename,os";

/** One game in LinuxGSM's list. */
export interface ServerListRow {
  /** Its shortname, such as `vh`: the image's tag. */
  shortname: string;
  /** Its server script, such as `vhserver`. */
  gameservername: string;
  /** The game's name, such as `Valheim`. */
  gamename: string;
  /** The distribution LinuxGSM builds it on. */
  os: string;
}

/** An image's index: its digest and the platforms its manifests are for. */
export interface ImageIndex {
  digest: string;
  platforms: string[];
}

/** The release tag `LINUXGSM.md` names on its `Tag:` line. */
export function readTag(text: string): string {
  const tag = /^Tag: `(v\d+\.\d+\.\d+)`$/m.exec(text)?.[1];
  if (tag === undefined) {
    throw new Error(
      `${LINUXGSM_FILE} names no LinuxGSM release tag: add a line such as "Tag: \`v26.6.0\`"`,
    );
  }
  return tag;
}

/**
 * What `catalog/game-consoles.yaml` misses of LinuxGSM's list at `tag`: a refresh that adds a game
 * fails until somebody says how its remote console works, or that it is unknown.
 */
export function unclassifiedGames(
  games: ReadonlyMap<string, ServerListRow>,
  tag: string,
  consoles: Pick<GameConsoles, "linuxgsm" | "games">,
): string[] {
  const problems: string[] = [];
  if (consoles.linuxgsm !== tag) {
    problems.push(
      `${GAME_CONSOLES_CATALOG_FILE}: linuxgsm: covers LinuxGSM ${consoles.linuxgsm}, but ${LINUXGSM_FILE} names ${tag}; classify the new release's games, then change it`,
    );
  }
  for (const { shortname, gamename } of games.values()) {
    if (Object.hasOwn(consoles.games, shortname)) continue;
    problems.push(
      `${GAME_CONSOLES_CATALOG_FILE}: games: doesn't classify \`${shortname}\` (${gamename}); verify its remote console, or give it a profile that is \`unknown\``,
    );
  }
  for (const shortname of Object.keys(consoles.games)) {
    if (games.has(shortname)) continue;
    problems.push(
      `${GAME_CONSOLES_CATALOG_FILE}: games.${shortname}: isn't in LinuxGSM ${tag}'s game list; remove it`,
    );
  }
  return problems;
}

/** Where LinuxGSM's game list is at `tag`. */
export function serverListUrl(tag: string): string {
  return `https://raw.githubusercontent.com/GameServerManagers/LinuxGSM/${tag}/lgsm/data/serverlist.csv`;
}

/** LinuxGSM's game list, by shortname. */
export function parseServerList(text: string): Map<string, ServerListRow> {
  const [header, ...rows] = text.split(/\r?\n/);
  if (header?.trim() !== SERVERLIST_HEADER) {
    throw new Error(
      `LinuxGSM's serverlist.csv has the columns \`${header ?? ""}\`, not \`${SERVERLIST_HEADER}\`: check the tag in ${LINUXGSM_FILE}`,
    );
  }
  const games = new Map<string, ServerListRow>();
  for (const [i, row] of rows.entries()) {
    if (row.trim() === "") continue;
    const [shortname, gameservername, gamename, os, ...rest] = row.split(",");
    if (os === undefined || rest.length > 0 || !shortname || !gameservername || !gamename) {
      throw new Error(`LinuxGSM's serverlist.csv line ${i + 2} doesn't hold four fields: ${row}`);
    }
    games.set(shortname, { shortname, gameservername, gamename, os });
  }
  return games;
}

/** The media types of an image index: OCI's, and Docker's manifest list. */
const INDEX_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
];

const TokenSchema = z.object({ token: z.string().min(1) });
const IndexSchema = z.object({
  manifests: z.array(
    z.object({
      platform: z
        .object({ os: z.string(), architecture: z.string(), variant: z.string().optional() })
        .optional(),
    }),
  ),
});

/** An anonymous pull token for LinuxGSM's images. */
export async function registryToken(fetch: Fetch): Promise<string> {
  const response = await fetch(`${REGISTRY}/token?scope=repository:${REGISTRY_PATH}:pull`);
  if (!response.ok) {
    throw new Error(
      `The registry refused an anonymous token (HTTP ${response.status}); try again later`,
    );
  }
  return TokenSchema.parse(await response.json()).token;
}

/**
 * The index digest of the image tagged `tag`, and its platforms (attestations left out). Reads the
 * index itself, so its bytes are checked against the digest the registry names.
 */
export async function readImageIndex(
  fetch: Fetch,
  token: string,
  tag: string,
): Promise<ImageIndex> {
  const url = `${REGISTRY}/v2/${REGISTRY_PATH}/manifests/${tag}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: INDEX_TYPES.join(", ") },
  });
  if (!response.ok) {
    throw new Error(
      `${url} answered HTTP ${response.status}: check that LinuxGSM builds \`${tag}\``,
    );
  }
  const type = (response.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
  if (!INDEX_TYPES.includes(type)) {
    throw new Error(
      `${url} is \`${type}\`, not an image index: a template pins an index's digest only`,
    );
  }
  const body = new Uint8Array(await response.arrayBuffer());
  const digest = response.headers.get("docker-content-digest") ?? "";
  const actual = `sha256:${createHash("sha256").update(body).digest("hex")}`;
  if (digest !== actual) {
    throw new Error(
      `${url}'s bytes are ${actual}, which doesn't match the digest the registry names (${digest || "none"})`,
    );
  }
  const index = IndexSchema.parse(JSON.parse(new TextDecoder().decode(body)));
  const platforms = new Set<string>();
  for (const { platform } of index.manifests) {
    if (platform === undefined || platform.os === "unknown") continue;
    const variant = platform.variant ? `/${platform.variant}` : "";
    platforms.add(`${platform.os}/${platform.architecture}${variant}`);
  }
  return { digest, platforms: [...platforms].sort() };
}

/** `text` broken into lines of at most `width` characters, at spaces. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter((w) => w !== "")) {
    if (line !== "" && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line === "" ? word : `${line} ${word}`;
  }
  if (line !== "") lines.push(line);
  return lines;
}

/** A YAML comment's text (each line led by a space), wrapped to fit `indent` within 100 columns. */
function comment(text: string, indent = 0): string {
  return wrap(text, 97 - indent)
    .map((line) => ` ${line}`)
    .join("\n");
}

/** `[a], [b]`: the labels a fact cites. */
const cite = (labels: readonly string[]) => labels.map((label) => `[${label}]`).join(", ");

/**
 * What a container on LinuxGSM's image gets back, since OpsCrew drops every capability. The image
 * starts as root on a `/data` of its own user's:
 * - `DAC_OVERRIDE`: root writes `/data/.machine-id` and OpsCrew's records of updates in it;
 * - `CHOWN`: the entrypoint hands `/data` and `/app` to the game's user;
 * - `SETUID`, `SETGID`: `gosu` runs the game as that user;
 * - `KILL`: the entrypoint passes a signal on to a command of the game's user, so a stuck update
 *   ends at the start-up script's time limit.
 *
 * A game whose start step sets the mode of what that user owns gets `FOWNER` as well, from its
 * overlay's `fownerFor` ({@link capabilitiesFor}).
 */
export const LINUXGSM_CAPABILITIES = ["CHOWN", "SETUID", "SETGID", "DAC_OVERRIDE", "KILL"] as const;

/** The capabilities of a game's container: the image's, and `FOWNER` where its start step needs it. */
export function capabilitiesFor(overlay: Pick<Overlay, "fownerFor">) {
  return [...LINUXGSM_CAPABILITIES, ...(overlay.fownerFor ? (["FOWNER"] as const) : [])];
}

/** The core's own `installSeconds`, and the most it takes. */
const INSTALL_SECONDS = { default: 1800, max: 7200 } as const;

/**
 * The longest a deploy waits for the first install of a game that downloads `gb` GB, in seconds:
 * three times what the download takes at 100 Mbit/s, for a slower line, unpacking and checking, and
 * 15 minutes for the rest (the image's own steps, LinuxGSM's and SteamCMD's files, the start), in
 * whole steps of 5 minutes. Never under the core's default, and never over the most it takes.
 */
export function installSecondsFor(gb: number): number {
  const seconds = Math.ceil((3 * downloadSeconds(gb)) / 300 + 3) * 300;
  return Math.min(INSTALL_SECONDS.max, Math.max(INSTALL_SECONDS.default, seconds));
}

/** How long `gb` GB take at 100 Mbit/s, 12.5 MB a second. */
const downloadSeconds = (gb: number) => (gb * 1000) / 12.5;

/** The `game` block every rendered Docker LinuxGSM template emits, and its matching control context. */
const LINUXGSM_RENDERED_GAME = { console: "linuxgsm" } as const;
const LINUXGSM_RENDERED_CONTEXT = gameControlContextFor({
  runtime: "docker",
  game: LINUXGSM_RENDERED_GAME,
});

/**
 * What `overlay` proves of the game's query, for the template: the verified query, `false` for a
 * game verified to answer none, or undefined while only LinuxGSM's config speaks of it.
 */
export function queryFact(overlay: Overlay): GameQueryFact | undefined {
  const { a2sQueryProtection, queryPort } = overlay;
  if (!a2sQueryProtection.value) {
    return hasSourceBesidesLinuxGsm(overlay, a2sQueryProtection.source) ? false : undefined;
  }
  if (queryPort?.protocol === undefined) return undefined;
  const { protocol, port } = queryPort;
  return { protocol, ...(port !== undefined && { port }) };
}

/** One game's generated files, by path under `templates/game-<shortname>/`. */
export function renderGame(input: {
  tag: string;
  row: ServerListRow;
  overlay: Overlay;
  overlayPath: string;
  image: ImageIndex;
  /** The text of {@link ENTRYPOINT_FILE}. */
  entrypoint: string;
  /** The text of {@link AGENT_FILE}. */
  agent: string;
  /** The text of the game's own start step in {@link START_STEP_DIR}, when it has one. */
  startStep?: string;
  /** Shared game-control descriptors (`catalog/game-controls.yaml`) used to resolve `overlay.gameControls`. */
  sharedGameControls?: readonly GameControlDescriptor[];
}): Record<string, string> {
  const {
    tag,
    row,
    overlay,
    overlayPath,
    image,
    entrypoint,
    agent,
    startStep,
    sharedGameControls = [],
  } = input;
  if (overlay.gameControls !== undefined) {
    const resolved = resolveGameControls(
      sharedGameControls,
      overlay.gameControls.controls,
      LINUXGSM_RENDERED_CONTEXT,
    );
    if (!resolved.ok) {
      throw new Error(
        resolved.problems
          .map((problem) => `${overlayPath}: gameControls.${problem.path}: ${problem.message}`)
          .join("\n"),
      );
    }
  }
  const { shortname } = row;
  const installSeconds = installSecondsFor(overlay.downloadGb.value);
  const query = queryFact(overlay);
  const arm64 = image.platforms.includes("linux/arm64");
  const generated = `Generated by \`pnpm games:generate\` from ${overlayPath} and LinuxGSM ${tag}'s game list; don't edit it by hand: change the overlay and run the generator again.`;

  const sources: [string, string, string][] = [
    [
      "serverlist",
      `https://github.com/GameServerManagers/LinuxGSM/blob/${tag}/lgsm/data/serverlist.csv`,
      `The row \`${[row.shortname, row.gameservername, row.gamename, row.os].join(",")}\`: the game's name, its server script and the image's tag.`,
    ],
    [
      "registry",
      `${REGISTRY}/v2/${REGISTRY_PATH}/manifests/${shortname}`,
      `The Docker-Content-Digest of the OCI image index, its bytes checked against it. Its manifests: ${image.platforms.join(", ") || "none named"}.`,
    ],
    [
      "image",
      "https://github.com/GameServerManagers/docker-gameserver/blob/27c264790625db2d2b06b70151046d38172a95b9/README.md",
      "README: `/data` is the `linuxgsm` user's home and holds every game server file; `UPDATE_CHECK=0` turns off LinuxGSM's scheduled update checks and `UPDATE_ON_START=false` skips the update at each start. LICENSE.md: MIT.",
    ],
    [
      "base",
      `${LINUXGSM_BASE}/entrypoint.sh`,
      "The image's entrypoint is `./entrypoint.sh` in its working folder `/app`; the script changes to `/app` itself and sets the `linuxgsm` user's home to `/data`. Given arguments, it runs that one LinuxGSM command (such as `update`) through entrypoint-user.sh as the `linuxgsm` user, and exits with its status.",
    ],
    [
      "base-user",
      `${LINUXGSM_BASE}/entrypoint-user.sh`,
      'A start without a command installs the game (`auto-install`) only while LGSM_SERVERFILES is empty. While it is empty, a command other than an install is refused: "Other commands can create files in serverfiles, which would make the next normal start skip the install."',
    ],
    [
      "node-registry",
      `https://registry-1.docker.io/v2/library/node/manifests/${NODE_IMAGE.tag}`,
      "The Docker-Content-Digest of the OCI image index, read on 2026-12-09; its manifests: linux/amd64, linux/arm64/v8, linux/ppc64le, linux/s390x.",
    ],
    [
      "node-image",
      "https://github.com/nodejs/docker-node/blob/124c15078a1583bc7507428f416af056abb0ee2b/26/trixie-slim/Dockerfile",
      "The official Node.js 26.14.0 image: the release's own binary, checked against its signed SHA-256 list, in /usr/local/bin/node. It installs `libatomic1` and keeps each package whose library the binary links (`ldd`).",
    ],
    [
      "node-licence",
      "https://github.com/nodejs/node/blob/v26.14.0/LICENSE",
      "Node.js is under the MIT licence.",
    ],
    [
      "agent",
      `files/${AGENT_NAME}`,
      "The game agent's build, copied byte for byte and pinned by its SHA-256. It reads the game's state, build, player count, mod install records and console and posts them to GameSrv on the OpsCrew dashboard with a token of the project's agents; it only reads and only calls out. It runs on Node.js 22.18 or later, stops on SIGTERM, and reads GAMESRV_URL (https only), GAMESRV_AGENT_TOKEN, GAMESRV_SERVER_ID, GAMESRV_DATA_DIR (default /data), GAMESRV_INSTANCE (default the image's GAMESERVER), GAMESRV_QUERY_PORT (none: no player count) and GAMESRV_QUERY_HOST (default `app`, the game's service).",
    ],
    [
      "core-workers",
      `${CORE}/blob/${CORE_COMMIT}/docs/guide/workers-and-cron.md`,
      "OpsCrew's guide: workers run from the app's own image, each in its own container with a memory limit, and publish no port. \"A command of plain words, such as `php artisan queue:work`, runs as it is, without a shell, so an `ENTRYPOINT` of your own Dockerfile gets the command itself.\"",
    ],
    [
      "core-env",
      `${CORE}/blob/${CORE_COMMIT}/docs/guide/databases.md`,
      "OpsCrew's guide: \"The workers read `worker.db.env` after `app.env`\": a worker gets the app's variables.",
    ],
    [
      "core-mounts",
      `${CORE}/blob/77da4ced6fa5db62194a140f69d4c45a62a250bc/docs/guide/game-server-agent.md`,
      'OpsCrew\'s guide, from 0.2.15: "The app\'s workers on its own server mount it read-only at `appDataPath` too, and with `game-update` the agent\'s control folder read-only at `/opscrew-control`"; workers placed on other servers get neither. Workers "get no `capAdd`", so "the entrypoint must hand a worker\'s command straight to `exec "$@"`, with no `chown` or `gosu`", and the game\'s own update runs only in the container that starts the game.',
    ],
    [
      "core-deploys",
      `${CORE}/blob/${CORE_DEPLOYS_COMMIT}/docs/guide/when-deploys-run.md`,
      "OpsCrew's guide: \"An app whose folder is the repository root reads nearly everything, so its deploy runs on any push except one that changes only OpsCrew's own files under `opscrew/`, other deploy workflows, or the folders of the repository's other apps.\"",
    ],
    [
      "core-console",
      `${CORE}/blob/${CORE_CONSOLE_COMMIT}/docs/adr/0043-game-server-standing-approval.md`,
      'OpsCrew\'s ADR 0043, its amendment of 2026-12-10: on LinuxGSM images "nothing reads the container\'s stdin", so a command written there "never reaches the game". "The game settings get `console: "attach" | "linuxgsm"` (`gameServer.agent.console`), `attach` by default. It is set explicitly (by the dashboard\'s catalog template or the user): the game\'s image is built from the repository\'s Dockerfile, and the plan doesn\'t record its base image." For `linuxgsm`, a console relay that "starts from the game\'s own pinned image" and "runs as the game\'s user" types the command into the game\'s tmux session; for `attach` "the reply carries `delivery: "unconfirmed"`". "A declared console wins." "When the declared settings set `game.console`, it replaces `gameServer.agent.console` in `opscrew/plan.yaml`."',
    ],
    [
      "core-health",
      `${CORE}/blob/${CORE_HEALTH_COMMIT}/docs/guide/apps-without-web.md`,
      'OpsCrew\'s guide, from 0.2.18: "LinuxGSM\'s container stays up when its game never starts", so `kind: linuxgsm` "looks for the game\'s session instead": "A deploy succeeds once the game has run for 30 seconds without a break." `installSeconds`, 300 to 7200, "is the longest a deploy waits in all, while the image prepares its folders and LinuxGSM installs, updates or starts the game". It needs an image that sets `GAMESERVER`, as LinuxGSM\'s do, and is refused on a Docker Swarm. A container in which LinuxGSM still installs at the limit stays, and the next deploy goes on from there.',
    ],
    ...(overlay.rconCommands === undefined
      ? []
      : [
          [
            "core-answers",
            `${CORE}/blob/${CORE_ANSWERS_COMMIT}/docs/guide/game-server-agent.md`,
            'OpsCrew\'s guide, from 0.2.18, on `rcon.commands`: "`rcon.commands: true` sends each command over RCON instead, and the reply carries the game\'s answer". "OpsCrew generates it and puts it in the variable `passwordVar` names", and the app\'s own start script must "write the variable\'s value into the game\'s config as its RCON password before the game starts, and turn RCON on there". "When RCON fails, the command fails": "OpsCrew never types it into the console instead."',
          ] as [string, string, string],
        ]),
    ...Object.entries(overlay.sources).map(
      ([label, source]) => [label, source.url, source.says] as [string, string, string],
    ),
  ];
  const header = [
    comment(generated),
    "",
    comment(`Sources, read on ${overlay.read} (the overlay's) and at generation (the registry's):`),
    ...sources.map(([label, url, says]) =>
      [` [${label}] ${url}`, ...wrap(says, 93).map((line) => `   ${line}`)].join("\n"),
    ),
    "",
    comment(
      `Note: Mods: GameSrv's mod install script is \`${MODS_SCRIPT_NAME}\` at the repository's root, beside the Dockerfile, which bakes it into the image as ${MODS_SCRIPT_PATH}, owned by root. The starter one installs nothing; GameSrv replaces it, with \`opscrew/game/${shortname}/mods.yaml\`, when a member pins a mod. It sits outside \`opscrew/\` because a push that changes only \`opscrew/\` doesn't deploy an app whose folder is the root [core-deploys], so a mod change there would never reach the server. The starter entrypoint runs it at each start of the game, as the game's user. At the first start, while \`serverfiles\` is empty, it runs LinuxGSM's \`auto-install\` first, because LinuxGSM installs the game only while \`serverfiles\` is empty and a mod folder made before the install would stop it [base-user]. An install that was cut off runs again at the next start; when it keeps failing although the game is complete, remove the folder \`/data/.opscrew-installing\` to start the game as it is. A failed install or a failed script stops the start, so the game never runs without its pinned mods.`,
    ),
    ...(overlay.notes ?? []).flatMap((note) => ["", comment(`Note: ${note}`)]),
  ].join("\n");

  const rconVar = overlay.rconCommands?.passwordVar ?? RCON_PASSWORD_VAR;
  const sharedRcon = overlay.rconCommands !== undefined && rconVar === RCON_PASSWORD_VAR;
  const template = {
    id: `game-${shortname}`,
    name: row.gamename,
    summary: overlay.summary,
    category: "game",
    // GameSrv and core 0.2.15 are live, so a template is offered unless its overlay says no.
    stage: overlay.offered ? "available" : "example",
    upstream: {
      homepage: overlay.homepage,
      source: "https://github.com/GameServerManagers/docker-gameserver",
      licence: `${overlay.licence.id} AND MIT`,
    },
    version: tag,
    ...(overlay.upgradeNote !== undefined && { upgradeNote: overlay.upgradeNote }),
    images: {
      app: { repository: IMAGE_REPOSITORY, tag: shortname, digest: image.digest },
      node: { ...NODE_IMAGE },
    },
    workdir: "/",
    healthCheck: { kind: "linuxgsm", installSeconds },
    ports: overlay.ports.map(({ port, protocol, purpose }) => ({ port, protocol, purpose })),
    storage: [
      {
        path: "/data",
        purpose: `LinuxGSM's home: the game's files, LinuxGSM's config and backups, and the saves in \`${overlay.saves.path}\`.`,
        ...(overlay.database !== undefined && { snapshot: "stopped" }),
      },
    ],
    workers: [{ name: "agent", command: AGENT_COMMAND, memoryMb: AGENT_MEMORY_MB }],
    resources: {
      memoryMb: { minimum: overlay.memoryMb.minimum, recommended: overlay.memoryMb.recommended },
      diskGb: overlay.diskGb.value,
    },
    settings: [
      {
        key: "update-check",
        label: "LinuxGSM's scheduled update checks (off: GameSrv updates the game)",
        env: "UPDATE_CHECK",
        type: "enum",
        values: ["0"],
        default: "0",
        required: true,
      },
      {
        key: "update-on-start",
        label: "Update the game at each start (off: GameSrv updates the game)",
        env: "UPDATE_ON_START",
        type: "enum",
        values: ["false"],
        default: "false",
        required: true,
      },
      ...(overlay.eula === undefined
        ? []
        : [
            {
              key: "eula",
              label: `${overlay.eula.label} (${overlay.eula.url})`,
              env: "EULA",
              type: "enum",
              values: ["true"],
              required: true,
            },
          ]),
      ...overlay.choices.map(({ source: _source, ...choice }) => ({
        ...choice,
        type: "enum",
        required: true,
      })),
      {
        key: "agent-gamesrv-url",
        label: "GameSrv's https address on the OpsCrew dashboard, which the game agent reports to",
        env: "GAMESRV_URL",
        type: "string",
        fill: "dashboard",
        module: "gamesrv",
        required: true,
      },
      {
        key: "agent-server-id",
        label: "The game server's id in GameSrv, which the game agent reports as",
        env: "GAMESRV_SERVER_ID",
        type: "string",
        required: true,
      },
      {
        key: "agent-data-dir",
        label: "The game's data folder the game agent reads (LinuxGSM's home)",
        env: "GAMESRV_DATA_DIR",
        type: "enum",
        values: ["/data"],
        default: "/data",
        required: true,
      },
      {
        key: "agent-instance",
        label: "LinuxGSM's instance whose state and console the game agent reads",
        env: "GAMESRV_INSTANCE",
        type: "enum",
        values: [row.gameservername],
        default: row.gameservername,
        required: true,
      },
      ...(overlay.queryPort?.port === undefined
        ? []
        : [
            {
              key: "agent-query-port",
              label: "The port the game agent asks for the player count (Steam's A2S query)",
              env: "GAMESRV_QUERY_PORT",
              type: "enum",
              values: [String(overlay.queryPort.port)],
              default: String(overlay.queryPort.port),
              required: true,
            },
          ]),
    ],
    secrets: [
      ...overlay.secrets.map(({ key, label, env, generated }) => ({
        key,
        label,
        env,
        source: generated ? "generated" : "user",
      })),
      {
        key: "agent-token",
        label:
          "A token of one of the project's agents, from the OpsCrew dashboard, which the game agent reports with",
        env: "GAMESRV_AGENT_TOKEN",
        source: "agent",
        module: "gamesrv",
      },
    ],
    // A server only: OpsCrew runs its game server agent, which the game agent's worker relies on,
    // only on servers it deploys with Docker Compose, not on a Portainer.
    targets: ["server"],
    actions: [...SHARED_GAME_ACTIONS, ...GAME_ACTIONS.map((action) => `gamesrv.${action}`)],
    extensions: {
      gamesrv: {
        gameId: shortname,
        engine: "linuxgsm",
        linuxgsmCode: row.gameservername,
        rconSupported: overlay.rconSupported.value,
        srvSupported: overlay.srvSupported.value,
        a2sQueryProtection: overlay.a2sQueryProtection.value,
        ...(query !== undefined && { query }),
        editableConfigs: overlay.editableConfigs.map((config) => config.path),
        modFolders: overlay.modFolders.map((folder) => folder.path),
        allowedActions: [...GAME_ACTIONS],
        ...(overlay.saveCommand !== undefined && { saveCommand: overlay.saveCommand.command }),
        ...(overlay.saveSettleSeconds !== undefined && {
          saveSettleSeconds: overlay.saveSettleSeconds.value,
        }),
        ...(overlay.savePauseCommand !== undefined && {
          savePauseCommand: overlay.savePauseCommand.command,
        }),
        ...(overlay.saveResumeCommand !== undefined && {
          saveResumeCommand: overlay.saveResumeCommand.command,
        }),
        ...(overlay.broadcastCommand !== undefined && {
          broadcastCommand: overlay.broadcastCommand.command,
        }),
      },
    },
    app: { capAdd: capabilitiesFor(overlay) },
    game: {
      ...LINUXGSM_RENDERED_GAME,
      ...(overlay.rconCommands !== undefined && {
        rcon: {
          ...(overlay.rconCommands.protocol !== undefined && {
            protocol: overlay.rconCommands.protocol,
          }),
          port: overlay.rconCommands.port,
          passwordVar: rconVar,
          commands: true,
          ...(gameHasZeroId(shortname) && { zeroId: true }),
        },
      }),
    },
    ...(overlay.gameControls !== undefined && {
      gameControls: {
        schemaVersion: overlay.gameControls.schemaVersion,
        controls: overlay.gameControls.controls,
      },
    }),
  };

  const doc = new Document(template);
  doc.commentBefore = header;
  /** Puts `text` above the key at `path`. */
  const note = (path: (string | number)[], text: string) => {
    const parent = path.length === 1 ? doc.contents : doc.getIn(path.slice(0, -1), true);
    const key = path.at(-1);
    if (typeof key === "number") {
      const node = doc.getIn(path, true) as Scalar | undefined;
      if (node) node.commentBefore = comment(text, 2 * path.length);
      return;
    }
    if (!isMap(parent)) return;
    const pair = parent.items.find((item) => isScalar(item.key) && item.key.value === key);
    if (pair && isScalar(pair.key)) pair.key.commentBefore = comment(text, 2 * (path.length - 1));
  };
  note(["name"], "[serverlist]: the game's name.");
  note(
    ["upstream", "licence"],
    `[image]: the image's scripts are MIT, and so is the Node.js binary the game agent runs on [node-licence]; ${cite(overlay.licence.source)}: the game itself is under its own terms. The agent itself is this catalog's file, under the catalog's licence.`,
  );
  note(
    ["version"],
    "LinuxGSM's release the game list was read at. The image is a weekly build pinned by its digest; LinuxGSM installs the game's own build into `/data` at the first start, so neither pins the game's version: `gamesrv.update` moves it.",
  );
  note(
    ["images", "app"],
    `[serverlist]: the tag is the shortname; [registry]: the digest.${arm64 ? "" : " The index has no linux/arm64 image, so the template doesn't run on arm64 servers."}`,
  );
  note(
    ["images", "node"],
    "[node-registry], [node-image]: the official Node.js image; the Dockerfile copies only its Node binary, which the game agent runs on.",
  );
  note(
    ["workdir"],
    "[image]: the kept folder is `/data`, so the working folder is `/` and `/data` is `data` relative to it. [base]: the starter entrypoint names LinuxGSM's by its full path, which changes to `/app` itself.",
  );
  note(
    ["healthCheck"],
    `[core-health]: a deploy waits until the game itself runs. The first install downloads ${overlay.downloadGb.value} GB (${cite(overlay.downloadGb.source)}); \`installSeconds\` is three times what that takes at 100 Mbit/s and 15 minutes more, from the core's default of 30 minutes to its most, 120.${
      installSeconds === INSTALL_SECONDS.max
        ? ` At that speed the download alone takes ${Math.round(downloadSeconds(overlay.downloadGb.value) / 60)} minutes: on a slower server a first deploy may end before LinuxGSM is done. LinuxGSM then goes on, and the next deploy waits for the rest [core-health].`
        : ""
    } An update of a server that has its files installs nothing. Before core 0.2.18 a deploy only checks that the container keeps running.`,
  );
  note(["ports"], "No `web`: a game server serves no HTTP; generation reports G3.");
  for (const [i, port] of overlay.ports.entries()) note(["ports", i], `${cite(port.source)}.`);
  note(
    ["storage"],
    `[image]: \`/data\`; ${cite(overlay.saves.source)}: the saves' folder.${
      overlay.database === undefined
        ? ""
        : ` ${cite(overlay.database.source)}: the game keeps ${overlay.database.name} in it. A database is only copied whole while nothing writes to it, so a snapshot stops the game while it copies the folder (from core 0.2.18). GameSrv's agent, when it runs, keeps the data in a folder of its own instead, which OpsCrew copies while the game runs.`
    }`,
  );
  note(
    ["workers"],
    "[agent]: the game agent, run from the app's image [core-workers], which the Dockerfile gives the agent's file and its Node binary; its command replaces the image's CMD, the start-up script, so it runs instead of the game. It publishes no port: it only calls out. On the app's own server it reads the game's data folder and the control folder read-only [core-mounts]. Its memory is the template's own judgement: one small Node process.",
  );
  note(["resources", "memoryMb"], `${cite(overlay.memoryMb.source)}.`);
  note(["resources", "diskGb"], `${cite(overlay.diskGb.source)}.`);
  note(
    ["settings"],
    "[image]: LinuxGSM's own updates stay off, and each setting takes only that value: a game update is GameSrv's bounded `gamesrv.update`, with a backup first. [base]: the starter entrypoint then runs LinuxGSM's `update` once for that update's request.",
  );
  if (overlay.eula !== undefined) {
    note(
      ["settings", template.settings.findIndex((setting) => setting.key === "eula")],
      `${cite(overlay.eula.source)}: the terms the server operator accepts. No default: the member sets it, so generation stops until they accept.`,
    );
  }
  const settingAt = (key: string) => template.settings.findIndex((setting) => setting.key === key);
  for (const choice of overlay.choices) {
    note(
      ["settings", settingAt(choice.key)],
      `${cite(choice.source)}: the owner's choice, which the start step gives the game at each start.`,
    );
  }
  note(
    ["settings", settingAt("agent-gamesrv-url")],
    "[agent]: where the game agent posts the heartbeat and the console, and the id of the game server it reports as. GameSrv fills in both when a member creates the game server in its tab.",
  );
  note(
    ["settings", settingAt("agent-data-dir")],
    `[agent], [image]: the game agent reads \`/data\`, which the core mounts read-only in the worker [core-mounts], and LinuxGSM's instance \`${row.gameservername}\` [serverlist]: each setting takes only that value.`,
  );
  if (overlay.queryPort?.port !== undefined) {
    note(
      ["settings", settingAt("agent-query-port")],
      `${cite(overlay.queryPort.source)}: the port the server answers Steam's A2S queries on, which the game agent asks at \`app\`, the game's service, for the player count.`,
    );
  }
  for (const [i, secret] of overlay.secrets.entries()) {
    note(
      ["secrets", i],
      `${cite(secret.source)}: ${secret.generated ? "OpsCrew generates it" : "the member gives it"}; the vault fills ${secret.env} in the app, and no template file holds its value.`,
    );
  }
  note(
    ["secrets", overlay.secrets.length],
    `[agent]: the member's browser makes a token of the project's agents for GameSrv, registers it and seals it into the vault, which fills GAMESRV_AGENT_TOKEN in the app, so the worker gets it too [core-env]. The start-up script${startStep === undefined ? "" : "s"} unset${startStep === undefined ? "s" : ""} it before LinuxGSM starts, so the game and its mods never inherit it.`,
  );
  note(
    ["actions"],
    "No `rollback`: a game update changes its saves in place. GameSrv's Day-2 actions run under its standing bounds.",
  );
  note(["extensions", "gamesrv", "linuxgsmCode"], "[serverlist]: the server script.");
  for (const flag of ["rconSupported", "srvSupported", "a2sQueryProtection"] as const) {
    note(["extensions", "gamesrv", flag], `${cite(overlay[flag].source)}.`);
  }
  if (query !== undefined) {
    note(
      ["extensions", "gamesrv", "query"],
      query === false
        ? `${cite(overlay.a2sQueryProtection.source)}: verified not to answer Steam's A2S queries, the one protocol OpsCrew's game server agent speaks.`
        : `${cite(overlay.queryPort?.source ?? [])}: the query OpsCrew's game server agent may ask for the player count, on the port in the game's container${query.port === undefined ? ", which the owner names: the game has no reliable default" : ""}. Only \`ports\` publishes a port.`,
    );
  }
  note(
    ["extensions", "gamesrv", "editableConfigs"],
    overlay.editableConfigs.length > 0
      ? `Relative to \`/data\`: ${overlay.editableConfigs.map((c) => `\`${c.path}\` ${cite(c.source)}`).join("; ")}.`
      : "None: the overlay names no config file the dashboard may edit; its notes say why.",
  );
  note(
    ["extensions", "gamesrv", "modFolders"],
    overlay.modFolders.length > 0
      ? `Where the mod loader reads mods, relative to \`/data\`: ${overlay.modFolders.map((f) => `\`${f.path}\` ${cite(f.source)}`).join("; ")}.`
      : "None: the overlay names no folder the server reads mods from; its notes say why.",
  );
  const { saveCommand, saveSettleSeconds, savePauseCommand, saveResumeCommand, broadcastCommand } =
    overlay;
  const missing = [
    ...(saveCommand === undefined
      ? [
          "No `saveCommand`: the overlay's sources document no safe running save (or no way to pause autosave during the copy), so a backup stops the game first.",
        ]
      : []),
    ...(broadcastCommand === undefined
      ? [
          `No \`broadcastCommand\`: ${saveCommand === undefined ? "they" : "the overlay's sources"} document none that tells every player a message, so GameSrv gives no countdown.`,
        ]
      : []),
  ];
  if (missing.length > 0) note(["extensions", "gamesrv", "allowedActions"], missing.join(" "));
  if (saveCommand !== undefined) {
    note(
      ["extensions", "gamesrv", "saveCommand"],
      `${cite(saveCommand.source)}: the console command that saves the world while the game runs; a backup sends it, waits for the save, then copies the world.${saveSettleSeconds === undefined ? " No `saveSettleSeconds`: no source says how long the save takes, so GameSrv waits its default." : ""}`,
    );
  }
  if (saveSettleSeconds !== undefined) {
    note(
      ["extensions", "gamesrv", "saveSettleSeconds"],
      `${cite(saveSettleSeconds.source)}: how long the save takes, in seconds, before the copy.`,
    );
  }
  if (savePauseCommand !== undefined) {
    note(
      ["extensions", "gamesrv", "savePauseCommand"],
      `${cite(savePauseCommand.source)}: the console command that pauses autosave before a running backup copies the world.`,
    );
  }
  if (saveResumeCommand !== undefined) {
    note(
      ["extensions", "gamesrv", "saveResumeCommand"],
      `${cite(saveResumeCommand.source)}: the console command that resumes autosave after the copy (sent even if the copy fails).`,
    );
  }
  if (broadcastCommand !== undefined) {
    note(
      ["extensions", "gamesrv", "broadcastCommand"],
      `${cite(broadcastCommand.source)}: the console command that tells every player a message; GameSrv's countdown puts its message at \`{message}\`.`,
    );
  }

  note(
    ["app"],
    `[base], [core-mounts]: LinuxGSM's image needs these capabilities under OpsCrew's container hardening, which drops every one. It starts as root, writes the machine's id into \`/data\`, which belongs to the game's user (\`DAC_OVERRIDE\`), hands \`/data\` and \`/app\` to that user (\`CHOWN\`) and runs the game as that user through gosu (\`SETUID\`, \`SETGID\`); and \`KILL\` lets the entrypoint end a stuck update of that user's.${overlay.fownerFor === undefined ? "" : ` \`FOWNER\`: ${overlay.fownerFor}`} The game itself keeps none.`,
  );
  note(
    ["game"],
    "[core-console]: every game here runs on LinuxGSM's image, in its tmux session, so a console relay from the game's own image types console commands there and their delivery is confirmed. Generation writes it into the declared app from core 0.2.15; an earlier core gets none and uses `attach`, which never reaches the game on this image: saves and broadcasts are lost, and the agent replies `unconfirmed`.",
  );
  if (overlay.rconCommands !== undefined) {
    note(
      ["game", "rcon"],
      `[core-answers], ${cite(overlay.rconCommands.source)}: from core 0.2.18 a console command goes over the game's RCON, and the reply has the game's answer. ${
        sharedRcon
          ? `OpsCrew generates the password in ${RCON_PASSWORD_VAR}, and the start-up script`
          : `The password is the secret in ${rconVar}, which OpsCrew generates, and the game's own start step`
      } turns RCON on with it before each start of the game. ${
        overlay.rconCommands.protocol === "fivem"
          ? "FiveM has its RCON on the port players use, over UDP, so anyone on the internet can try passwords there, and only OpsCrew's 32 random characters protect it. After several wrong passwords the game gives no answer for a while, so an answer that doesn't come can also mean a wrong password."
          : "The port isn't in `ports`, so nothing publishes it."
      }${
        gameHasZeroId(shortname)
          ? " The game's answers carry packet id 0 or the login's instead of the command's, as OpsCrew's own list of RCON games says, so `zeroId` has the agent take those."
          : ""
      } An earlier core gets the console alone${sharedRcon ? ", and RCON stays as LinuxGSM set it" : ""}.`,
    );
  }
  if (overlay.gameControls !== undefined) {
    note(
      ["gameControls"],
      `${cite(overlay.gameControls.source)}: optional game-control references verified against \`${GAME_CONTROLS_CATALOG_FILE}\`.`,
    );
  }

  /** `text` as Dockerfile comment lines. */
  const hash = (text: string) => `#${comment(text).split("\n").join("\n#")}`;
  const first = startStep === undefined ? ENTRYPOINT_NAME : START_STEP_NAME;
  if (overlay.fownerFor !== undefined && startStep === undefined) {
    throw new Error(
      `${overlayPath}: \`fownerFor\` needs the game's start step, ${START_STEP_DIR}/${shortname}.sh`,
    );
  }
  if (overlay.choices.length > 0 && startStep === undefined) {
    throw new Error(
      `${overlayPath}: \`choices\` needs the game's start step, ${START_STEP_DIR}/${shortname}.sh`,
    );
  }
  if (overlay.launchThroughStep && startStep === undefined) {
    throw new Error(
      `${overlayPath}: \`launchThroughStep\` needs the game's start step, ${START_STEP_DIR}/${shortname}.sh`,
    );
  }
  const dockerfile = [
    hash(generated),
    "#",
    hash(
      `LinuxGSM's ${row.gamename} image, pinned by its index digest, with OpsCrew's game agent. The game starts through ${startStep === undefined ? "" : `${START_STEP_NAME}, the game's own start step, which then hands over to `}${ENTRYPOINT_NAME}: it runs LinuxGSM's update once for each new update request, installs the game at its first start, runs GameSrv's mod install script, then hands over to LinuxGSM's entrypoint, \`/app/entrypoint.sh\`. It runs as root, so it is owned by root and kept outside \`/app\`, which LinuxGSM's entrypoint hands to the game's user. OpsCrew keeps \`/data\` relative to the working folder \`/\`, so LinuxGSM's entrypoint is named by its full path (the script changes to \`/app\` itself).`,
    ),
    "FROM {{image:app}}",
    "",
    hash(
      `The game agent's folder, readable by every user, and \`libatomic1\`, which the official Node binary links (template.yaml's [node-image]), from the image's own distribution.`,
    ),
    "RUN apt-get update \\",
    "    && apt-get install -y --no-install-recommends libatomic1 \\",
    "    && rm -rf /var/lib/apt/lists/* \\",
    `    && install -d -o root -g root -m 0755 ${AGENT_DIR}`,
    "",
    hash(
      `The one Node binary the game agent runs on, from the official Node.js image ([node-image]), and the agent ([agent]), in their own folder: off \`PATH\`, so LinuxGSM's own Node stays as it is. Owned by root and read-only to the game's user.`,
    ),
    `COPY --from={{image:node}} --chown=root:root --chmod=0755 /usr/local/bin/node ${AGENT_DIR}/node`,
    `COPY --chown=root:root --chmod=0644 ${AGENT_NAME} ${AGENT_DIR}/${AGENT_NAME}`,
    "",
    `COPY --chown=root:root --chmod=0755 ${ENTRYPOINT_NAME} /usr/local/bin/`,
    ...(startStep === undefined
      ? []
      : [`COPY --chown=root:root --chmod=0755 ${START_STEP_NAME} /usr/local/bin/`]),
    ...(overlay.launchThroughStep
      ? [
          "",
          hash(
            `LinuxGSM starts the game process through the start step (its \`preexecutable\` setting), in every container command that starts the game.`,
          ),
          `ENV preexecutable="/usr/local/bin/${START_STEP_NAME} --launch-game"`,
        ]
      : []),
    "",
    hash(
      `LinuxGSM's scripts drop the agent's variables${sharedRcon ? " and RCON's password" : ""} before they start the game: Bash reads this file as each of them starts.`,
    ),
    ...bashEnvLines(sharedRcon),
    "",
    hash(
      `GameSrv's mod install script, which ${ENTRYPOINT_NAME} runs as the game's user at each start of the game, after LinuxGSM's first install (template.yaml's note on mods). Owned by root and outside \`/data\`, so neither the game nor a mod can change it.`,
    ),
    `COPY --chown=root:root --chmod=0755 ${MODS_SCRIPT_NAME} ${MODS_SCRIPT_PATH}`,
    "",
    hash(
      `The start-up script is the image's CMD, not its ENTRYPOINT: the app runs it as before, and the worker \`agent\`'s command (\`${AGENT_COMMAND}\`) replaces it ([core-workers]). LinuxGSM's ENTRYPOINT would get that command as arguments and run it as a LinuxGSM command.`,
    ),
    "ENTRYPOINT []",
    `CMD ["/usr/local/bin/${first}"]`,
    "WORKDIR /",
    "",
  ].join("\n");

  return {
    "template.yaml": doc.toString({ lineWidth: 100 }),
    "sample-inputs.yaml": [
      hash(generated),
      "settings:",
      ...(overlay.eula === undefined ? [] : ['  eula: "true"']),
      `  agent-gamesrv-url: ${SAMPLE_AGENT_URL}`,
      `  agent-server-id: ${SAMPLE_SERVER_ID}`,
      "",
    ].join("\n"),
    "files/Dockerfile": dockerfile,
    [`files/${MODS_SCRIPT_NAME}`]: starterModsScript(shortname),
    [`files/${ENTRYPOINT_NAME}`]: entrypoint,
    [`files/${AGENT_NAME}`]: agent,
    ...(startStep !== undefined && { [`files/${START_STEP_NAME}`]: startStep }),
  };
}

/**
 * The generated files, by path from the catalog's root, for each overlay in `overlays` (its path
 * to its YAML), each starting through `entrypoint`, the text of {@link ENTRYPOINT_FILE}, after its
 * game's own step in `startSteps` (by shortname) when it has one, and each running `agent`, the
 * text of {@link AGENT_FILE}, as its worker. Fetches nothing when there is no overlay.
 */
export async function generateGames(input: {
  tag: string;
  overlays: ReadonlyMap<string, string>;
  fetch: Fetch;
  entrypoint: string;
  agent: string;
  startSteps?: ReadonlyMap<string, string>;
  sharedGameControls?: readonly GameControlDescriptor[];
  /** The consoles' file, which must classify exactly the games in LinuxGSM's list. */
  gameConsoles?: Pick<GameConsoles, "linuxgsm" | "games">;
  /** The settings' file, which must have every generated game's template. */
  gameSettings?: Pick<GameSettings, "templates">;
}): Promise<Map<string, string>> {
  const { tag, fetch, entrypoint, agent } = input;
  const startSteps = input.startSteps ?? new Map<string, string>();
  const sharedGameControls = input.sharedGameControls ?? [];
  const overlays: { path: string; overlay: Overlay }[] = [];
  const problems: string[] = [];
  for (const [path, text] of [...input.overlays].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const result = OverlaySchema.safeParse(parse(text));
    if (!result.success) {
      for (const issue of result.error.issues) {
        problems.push(`${path}: ${fieldName(issue.path)}: ${issue.message}`);
      }
      continue;
    }
    const expected = `${OVERLAY_DIR}/${result.data.shortname}.yaml`;
    if (path !== expected) {
      problems.push(
        `${path}: its shortname is \`${result.data.shortname}\`, so the file must be ${expected}`,
      );
      continue;
    }
    if (result.data.gameControls !== undefined) {
      const resolved = resolveGameControls(
        sharedGameControls,
        result.data.gameControls.controls,
        LINUXGSM_RENDERED_CONTEXT,
      );
      if (!resolved.ok) {
        for (const problem of resolved.problems) {
          problems.push(`${path}: gameControls.${problem.path}: ${problem.message}`);
        }
        continue;
      }
    }
    overlays.push({ path, overlay: result.data });
  }
  for (const shortname of [...startSteps.keys()].sort()) {
    if (!overlays.some(({ overlay }) => overlay.shortname === shortname)) {
      problems.push(
        `${START_STEP_DIR}/${shortname}.sh: no overlay names the game \`${shortname}\`, so nothing would run it`,
      );
    }
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const files = new Map<string, string>();
  if (overlays.length === 0) return files;

  const response = await fetch(serverListUrl(tag));
  if (!response.ok) {
    throw new Error(
      `LinuxGSM's game list at ${tag} answered HTTP ${response.status}: check the tag in ${LINUXGSM_FILE}`,
    );
  }
  const games = parseServerList(await response.text());
  if (input.gameConsoles !== undefined) {
    problems.push(...unclassifiedGames(games, tag, input.gameConsoles));
  }
  for (const { overlay } of overlays) {
    if (!games.has(overlay.shortname)) {
      problems.push(
        `\`${overlay.shortname}\` isn't in LinuxGSM ${tag}'s game list: check the overlay's shortname`,
      );
    }
    const id = `game-${overlay.shortname}`;
    if (input.gameSettings !== undefined && !Object.hasOwn(input.gameSettings.templates, id)) {
      problems.push(
        `${GAME_SETTINGS_CATALOG_FILE}: templates: doesn't have \`${id}\`; describe the game's settings, or give a \`reason\` for having none`,
      );
    }
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));

  const token = await registryToken(fetch);
  for (const { path, overlay } of overlays) {
    const row = games.get(overlay.shortname) as ServerListRow;
    const image = await readImageIndex(fetch, token, overlay.shortname);
    const startStep = startSteps.get(overlay.shortname);
    const rendered = renderGame({
      tag,
      row,
      overlay,
      overlayPath: path,
      image,
      entrypoint,
      agent,
      ...(startStep !== undefined && { startStep }),
      sharedGameControls,
    });
    for (const [file, text] of Object.entries(rendered)) {
      files.set(`templates/game-${overlay.shortname}/${file}`, text);
    }
  }
  return files;
}

/** The catalog's root: two folders above this script. */
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** Generates the game templates under `root`; returns the exit code. */
export async function main(
  options: { root?: string; fetch?: Fetch; print?: (line: string) => void } = {},
): Promise<number> {
  const root = options.root ?? ROOT;
  const print = options.print ?? ((line: string) => console.log(line));
  try {
    const tag = readTag(await readFile(join(root, LINUXGSM_FILE), "utf8"));
    const overlays = new Map<string, string>();
    for (const name of (await readdir(join(root, OVERLAY_DIR))).sort()) {
      if (!name.endsWith(".yaml")) continue;
      overlays.set(`${OVERLAY_DIR}/${name}`, await readFile(join(root, OVERLAY_DIR, name), "utf8"));
    }
    const entrypoint = await readFile(join(root, ENTRYPOINT_FILE), "utf8");
    const agent = await readFile(join(root, AGENT_FILE), "utf8");
    const startSteps = new Map<string, string>();
    for (const name of (await readdir(join(root, START_STEP_DIR))).sort()) {
      if (!name.endsWith(".sh")) continue;
      startSteps.set(name.slice(0, -3), await readFile(join(root, START_STEP_DIR, name), "utf8"));
    }
    const catalogPath = join(root, GAME_CONTROLS_CATALOG_FILE);
    const catalogRaw = await readFile(catalogPath, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        throw new Error(
          `${GAME_CONTROLS_CATALOG_FILE}: is missing; add ${GAME_CONTROLS_CATALOG_FILE} with schemaVersion: 1 and descriptors: []`,
        );
      }
      throw error;
    });
    const parsedCatalog = GameControlCatalogSchema.safeParse(parse(catalogRaw));
    if (!parsedCatalog.success) {
      throw new Error(
        parsedCatalog.error.issues
          .map(
            (issue) => `${GAME_CONTROLS_CATALOG_FILE}: ${fieldName(issue.path)}: ${issue.message}`,
          )
          .join("\n"),
      );
    }
    const sharedGameControls: readonly GameControlDescriptor[] = parsedCatalog.data.descriptors;
    const consolesRaw = await readFile(join(root, GAME_CONSOLES_CATALOG_FILE), "utf8");
    const parsedConsoles = GameConsolesSchema.safeParse(parse(consolesRaw));
    if (!parsedConsoles.success) {
      throw new Error(
        parsedConsoles.error.issues
          .map(
            (issue) => `${GAME_CONSOLES_CATALOG_FILE}: ${fieldName(issue.path)}: ${issue.message}`,
          )
          .join("\n"),
      );
    }
    const settingsRaw = await readFile(join(root, GAME_SETTINGS_CATALOG_FILE), "utf8");
    const parsedSettings = GameSettingsSchema.safeParse(parse(settingsRaw));
    if (!parsedSettings.success) {
      throw new Error(
        parsedSettings.error.issues
          .map(
            (issue) => `${GAME_SETTINGS_CATALOG_FILE}: ${fieldName(issue.path)}: ${issue.message}`,
          )
          .join("\n"),
      );
    }
    const files = await generateGames({
      tag,
      overlays,
      fetch: options.fetch ?? fetch,
      entrypoint,
      agent,
      startSteps,
      sharedGameControls,
      gameConsoles: parsedConsoles.data,
      gameSettings: parsedSettings.data,
    });
    for (const [path, text] of files) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const ids = new Set([...files.keys()].map((path) => path.split("/")[1]));
    print(
      `LinuxGSM ${tag}: wrote ${ids.size} game template${ids.size === 1 ? "" : "s"} (${[...ids].join(", ")}).`,
    );
    return 0;
  } catch (error) {
    print(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
