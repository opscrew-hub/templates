/**
 * Writes `schema/src/core-rcon-games.ts`: OpsCrew's own list of the bare-metal LinuxGSM games whose
 * RCON it sets up, and its reason for each of the others, copied from one commit of the public
 * `opscrew-hub/opscrew` repository.
 *
 *   pnpm rcon:sync <commit> <release>
 *
 * `<release>` is the first OpsCrew release that has that commit. A game whose entry is as the copy
 * has it keeps the release it came with; a new or changed one gets `<release>`, so the copy never
 * describes an older OpsCrew by a newer entry. How to use it: docs/game-consoles.md.
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { CORE_RCON_GAMES } from "../schema/src/core-rcon-games";
import { coreAtLeast } from "../schema/src/core-version";
import type { CoreRconGame } from "../schema/src/game-consoles";

const CORE_FILE = "packages/plan-schema/src/linuxgsm-rcon.ts";
const OUT = fileURLToPath(new URL("../schema/src/core-rcon-games.ts", import.meta.url));

/** What the copy reads of the core's module, which imports nothing. */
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

async function sync(commit: string | undefined, release: string | undefined): Promise<void> {
  if (commit === undefined || !/^[0-9a-f]{40}$/.test(commit) || !coreAtLeast(release, "0.2.18")) {
    throw new Error("Usage: pnpm rcon:sync <40-character commit of opscrew-hub/opscrew> <release>");
  }
  const url = `https://raw.githubusercontent.com/opscrew-hub/opscrew/${commit}/${CORE_FILE}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const { parse } = await import("yaml");
  const consoles = parse(
    await readFile(new URL("../catalog/game-consoles.yaml", import.meta.url), "utf8"),
  ) as { games: Record<string, unknown> };
  const folder = await mkdtemp(join(tmpdir(), "core-rcon-"));
  try {
    const file = join(folder, "linuxgsm-rcon.ts");
    await writeFile(file, await response.text());
    const core = (await import(pathToFileURL(file).href)) as CoreRconModule;
    const text = coreRconSource(core, {
      commit,
      release: release as string,
      shortnames: Object.keys(consoles.games),
      known: CORE_RCON_GAMES,
    });
    await writeFile(OUT, text);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  const biome = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");
  const formatted = spawnSync(process.execPath, [biome, "check", "--write", OUT], {
    stdio: "inherit",
  });
  if (formatted.status !== 0) throw new Error("biome could not format the copy");
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  sync(process.argv[2], process.argv[3]).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
