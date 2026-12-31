/**
 * Writes two copies from one commit of the public `opscrew-hub/opscrew` repository:
 *
 * - `schema/src/core-rcon-games.ts`: OpsCrew's own list of the bare-metal LinuxGSM games whose RCON
 *   it sets up, and its reason for each of the others;
 * - `schema/src/core-rcon-dialects.ts`: the games whose players OpsCrew's agent can act on, with
 *   what each control takes, and the descriptor in `catalog/game-controls.yaml` with those inputs.
 *
 *   pnpm rcon:sync <commit> <release>
 *
 * `<release>` is the first OpsCrew release that has that commit. A game whose entry is as the copy
 * has it keeps the release it came with; a new or changed one gets `<release>`, so the copy never
 * describes an older OpsCrew by a newer entry. How to use it: docs/game-consoles.md and, for the
 * controls, docs/game-controls.md.
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { CORE_RCON_DIALECTS } from "../schema/src/core-rcon-dialects";
import { CORE_RCON_GAMES } from "../schema/src/core-rcon-games";
import { coreAtLeast } from "../schema/src/core-version";
import type { CoreControlParam, CoreRconDialect, CoreRconGame } from "../schema/src/game-consoles";
import {
  GameControlCatalogSchema,
  type GameControlDescriptor,
  type GameControlInput,
} from "../schema/src/game-controls";

const CORE_FILE = "packages/plan-schema/src/linuxgsm-rcon.ts";
const CORE_CONTRACTS_FILE = "packages/contracts/src/game-server.ts";
const CORE_DIALECTS_FILE = "packages/plan-schema/src/game-server.ts";
const OUT = fileURLToPath(new URL("../schema/src/core-rcon-games.ts", import.meta.url));
const DIALECTS_OUT = fileURLToPath(new URL("../schema/src/core-rcon-dialects.ts", import.meta.url));

/** What the copy reads of the core's module. */
export interface CoreRconModule {
  LINUXGSM_RCON_GAMES: Readonly<
    Record<string, Omit<CoreRconGame, "since"> & { evidence: string; checkedLive: boolean }>
  >;
  linuxGsmRconRefusal(serverScript: string): string;
  linuxGsmRconTransport(game: { protocol: string }): "tcp" | "udp";
}

/** The LinuxGSM script of a game, as generation derives it. */
const scriptOf = (shortname: string) => `${shortname.replace(/[^a-z0-9]/g, "")}server`;

/** The copy's source text, before formatting: each of `shortnames` as a game or with a reason. */
export function coreRconSource(
  core: CoreRconModule,
  {
    commit,
    release,
    shortnames,
    known = {},
  }: {
    commit: string;
    release: string;
    shortnames: readonly string[];
    known?: Readonly<Record<string, CoreRconGame>>;
  },
): string {
  const games: Record<string, CoreRconGame> = {};
  const refusals: Record<string, string> = {};
  const protocols: Record<string, "tcp" | "udp"> = {
    source: core.linuxGsmRconTransport({ protocol: "source" }),
    bercon: core.linuxGsmRconTransport({ protocol: "bercon" }),
  };
  const left = new Set(Object.keys(core.LINUXGSM_RCON_GAMES));
  for (const shortname of [...shortnames].sort()) {
    const script = scriptOf(shortname);
    const game = Object.hasOwn(core.LINUXGSM_RCON_GAMES, script)
      ? core.LINUXGSM_RCON_GAMES[script]
      : undefined;
    if (game === undefined) {
      refusals[shortname] = core.linuxGsmRconRefusal(script);
      continue;
    }
    left.delete(script);
    const { evidence: _evidence, checkedLive: _checkedLive, ...rest } = game;
    const { since: before, ...was } = known[shortname] ?? {};
    const same = before !== undefined && isDeepStrictEqual(was, rest);
    games[shortname] = {
      since: same && coreAtLeast(release, before) ? before : release,
      ...rest,
    };
    protocols[game.protocol] = core.linuxGsmRconTransport(game);
  }
  if (left.size > 0) {
    throw new Error(
      `OpsCrew lists ${[...left].join(", ")}, which catalog/game-consoles.yaml doesn't have; add them there first`,
    );
  }
  const json = (value: unknown) => JSON.stringify(value, null, 2);
  return `/**
 * OpsCrew's own list of the games whose RCON it sets up on a server without Docker, and its reason
 * for each of the others, by LinuxGSM shortname: a copy of
 * \`${CORE_FILE}\` in opscrew-hub/opscrew. Written by
 * \`pnpm rcon:sync\`; never edit it by hand (docs/game-consoles.md).
 */
import type { CoreRconGame } from "./game-consoles";

/** The commit of opscrew-hub/opscrew it was copied from. */
export const CORE_RCON_COMMIT = ${json(commit)};

/** The RCON protocols OpsCrew's agent speaks, each with its transport. */
export const CORE_RCON_PROTOCOLS = ${json(protocols)} as const;

/** The games whose RCON OpsCrew sets up, each with the first release that does. */
export const CORE_RCON_GAMES: Readonly<Record<string, CoreRconGame>> = ${json(games)};

/** Why OpsCrew sets up no RCON for the others, in words that follow the game's name. */
export const CORE_RCON_REFUSALS: Readonly<Record<string, string>> = ${json(refusals)};
`;
}

/** One entry of the core's `GAME_RCON_DIALECTS`, as far as the copy reads it. */
export interface CoreDialect {
  readonly protocol: string;
  readonly docker: boolean;
  readonly nativeServerScripts?: readonly string[];
  readonly handlers: Readonly<
    Record<string, { readonly params: Readonly<Record<string, CoreControlParam>> }>
  >;
}

/**
 * The statement `GAME_RCON_DIALECTS` of the core's `source`, with the constants it is made of, as a
 * module of its own: the file imports the rest of the core.
 */
export function dialectsModule(source: string): string {
  const constants = new Map(
    [...source.matchAll(/^(?:export )?const ([A-Z][A-Z0-9_]*)\b[^=\n]*= [\s\S]*?;$/gm)].map(
      ([text, name = ""]) => [name, text.replace(/^export /, "")] as const,
    ),
  );
  const parts: string[] = [];
  const add = (name: string) => {
    const text = constants.get(name);
    if (text === undefined) return;
    constants.delete(name);
    for (const [used] of text.matchAll(/\b[A-Z][A-Z0-9_]*\b/g)) add(used);
    parts.push(text.replace(/ satisfies [\s\S]*;$/, ";"));
  };
  add("GAME_RCON_DIALECTS");
  if (parts.length === 0) throw new Error(`${CORE_DIALECTS_FILE} has no GAME_RCON_DIALECTS`);
  return `${parts.join("\n")}\nexport { GAME_RCON_DIALECTS };\n`;
}

/** What the core takes for `input`: its limits, without the words a person reads. */
function paramOf(input: GameControlInput): CoreControlParam | undefined {
  if (!input.required) return undefined;
  if (input.type === "integer" && input.min !== undefined && input.max !== undefined) {
    return { type: "integer", min: input.min, max: input.max };
  }
  // A fixed length says no more than the pattern does; any other one the core doesn't know.
  if (
    input.type === "string" &&
    input.pattern !== undefined &&
    (input.minLength === undefined || input.minLength === input.maxLength)
  ) {
    return { type: "string", pattern: input.pattern, maxLength: input.maxLength };
  }
  return undefined;
}

/**
 * The shared descriptor that takes exactly `params` for the core's `handler`: the one of its name,
 * or one that adds what differs after a hyphen (`players.kick-uuid`).
 */
export function controlOf(
  handler: string,
  params: Readonly<Record<string, CoreControlParam>>,
  descriptors: readonly GameControlDescriptor[],
  handlers: readonly string[],
): string | undefined {
  // The longest name wins: `players.ban-permanent-uuid` isn't a form of `players.ban`.
  const handlerOf = (id: string) =>
    handlers
      .filter((name) => id === name || id.startsWith(`${name}-`))
      .sort((a, b) => b.length - a.length)[0];
  return descriptors.find(
    ({ id, inputs = [] }) =>
      handlerOf(id) === handler &&
      isDeepStrictEqual(Object.fromEntries(inputs.map((one) => [one.key, paramOf(one)])), params),
  )?.id;
}

/** The copy of the dialects, before formatting. */
export function coreDialectsSource(
  core: Readonly<Record<string, CoreDialect>>,
  {
    commit,
    release,
    shortnames,
    descriptors,
    known = {},
  }: {
    commit: string;
    release: string;
    shortnames: readonly string[];
    descriptors: readonly GameControlDescriptor[];
    known?: Readonly<Record<string, CoreRconDialect>>;
  },
): string {
  const handlers = [...new Set(Object.values(core).flatMap((one) => Object.keys(one.handlers)))];
  const missing: string[] = [];
  const dialects: Record<string, CoreRconDialect> = {};
  for (const [id, own] of Object.entries(core)) {
    const nativeGames = (own.nativeServerScripts ?? []).flatMap((script) => {
      const game = shortnames.find((name) => scriptOf(name) === script);
      if (game === undefined) missing.push(`${script} of ${id} in catalog/game-consoles.yaml`);
      return game ?? [];
    });
    const controls = Object.entries(own.handlers).map(([handler, { params }]) => {
      const control = controlOf(handler, params, descriptors, handlers);
      if (control === undefined) {
        missing.push(
          `${handler} of ${id} in catalog/game-controls.yaml, with the inputs ${JSON.stringify(params)}`,
        );
      }
      return { id: control ?? "", handler, params };
    });
    const entry = { protocol: own.protocol, docker: own.docker, nativeGames, controls };
    const { since: before, ...was } = known[id] ?? {};
    const same = before !== undefined && isDeepStrictEqual(was, entry);
    dialects[id] = { since: same && coreAtLeast(release, before) ? before : release, ...entry };
  }
  if (missing.length > 0) {
    throw new Error(
      `OpsCrew has these, and the catalog doesn't; add them first:\n${missing.join("\n")}`,
    );
  }
  const json = (value: unknown) => JSON.stringify(value, null, 2);
  return `/**
 * The games whose players OpsCrew's agent can act on over RCON, by the id of their command set: a
 * copy of \`GAME_RCON_DIALECTS\` in \`${CORE_DIALECTS_FILE}\` of opscrew-hub/opscrew,
 * with each control's descriptor in \`catalog/game-controls.yaml\`. Written by
 * \`pnpm rcon:sync\`; never edit it by hand (docs/game-controls.md).
 */
import type { CoreRconDialect } from "./game-consoles";

/** The commit of opscrew-hub/opscrew it was copied from. */
export const CORE_DIALECTS_COMMIT = ${json(commit)};

export const CORE_RCON_DIALECTS = ${json(dialects)} as const satisfies Record<string, CoreRconDialect>;
`;
}

/**
 * The core's `source` as a file beside `contracts.ts`, the one file of `@opscrew/contracts` it
 * takes its lists from. It may import nothing else, since nothing else is fetched.
 */
export function besideContracts(source: string): string {
  const text = source.replace(/ from "@opscrew\/contracts";$/gm, ' from "./contracts.ts";');
  const other = [...text.matchAll(/ from "([^"]+)";$/gm)].find(
    ([, name]) => name !== "./contracts.ts",
  );
  if (other !== undefined) throw new Error(`${CORE_FILE} imports ${other[1]} now; fetch that too`);
  return text;
}

/** The text of `path` in the core at `commit`. */
async function coreFile(commit: string, path: string): Promise<string> {
  const url = `https://raw.githubusercontent.com/opscrew-hub/opscrew/${commit}/${path}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
}

async function sync(commit: string | undefined, release: string | undefined): Promise<void> {
  if (commit === undefined || !/^[0-9a-f]{40}$/.test(commit) || !coreAtLeast(release, "0.2.18")) {
    throw new Error("Usage: pnpm rcon:sync <40-character commit of opscrew-hub/opscrew> <release>");
  }
  const { parse } = await import("yaml");
  const catalog = async (file: string) =>
    parse(await readFile(new URL(`../catalog/${file}`, import.meta.url), "utf8"));
  const consoles = (await catalog("game-consoles.yaml")) as { games: Record<string, unknown> };
  const { descriptors } = GameControlCatalogSchema.parse(await catalog("game-controls.yaml"));
  const shortnames = Object.keys(consoles.games);
  const folder = await mkdtemp(join(tmpdir(), "core-rcon-"));
  try {
    const file = join(folder, "linuxgsm-rcon.ts");
    await writeFile(join(folder, "contracts.ts"), await coreFile(commit, CORE_CONTRACTS_FILE));
    await writeFile(file, besideContracts(await coreFile(commit, CORE_FILE)));
    const core = (await import(pathToFileURL(file).href)) as CoreRconModule;
    const dialects = join(folder, "dialects.ts");
    await writeFile(dialects, dialectsModule(await coreFile(commit, CORE_DIALECTS_FILE)));
    const { GAME_RCON_DIALECTS } = (await import(pathToFileURL(dialects).href)) as {
      GAME_RCON_DIALECTS: Record<string, CoreDialect>;
    };
    const about = { commit, release: release as string, shortnames };
    const games = coreRconSource(core, { ...about, known: CORE_RCON_GAMES });
    const players = coreDialectsSource(GAME_RCON_DIALECTS, {
      ...about,
      descriptors,
      known: CORE_RCON_DIALECTS,
    });
    await writeFile(OUT, games);
    await writeFile(DIALECTS_OUT, players);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  const biome = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");
  const formatted = spawnSync(process.execPath, [biome, "check", "--write", OUT, DIALECTS_OUT], {
    stdio: "inherit",
  });
  if (formatted.status !== 0) throw new Error("biome could not format the copies");
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  sync(process.argv[2], process.argv[3]).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
