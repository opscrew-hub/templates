import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** 7 Days to Die's start step, which the generator puts in its template before the shared one. */
const SCRIPT = fileURLToPath(new URL("./sdtd.sh", import.meta.url));
const SH =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
    ? "C:\\Program Files\\Git\\bin\\sh.exe"
    : "sh";
const STEAM = [
  "-crossplatform=None",
  "-serverplatforms=Steam,LAN",
  "-EACEnabled=false",
  "-ServerAllowCrossplay=false",
];
const CROSSPLAY = ["-EACEnabled=true", "-ServerAllowCrossplay=true"];

let root = "";
beforeAll(() => {
  root = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "opscrew-sdtd-"));
  const entrypoint = join(root, "usr/local/bin/opscrew-game-entrypoint.sh");
  mkdirSync(join(entrypoint, ".."), { recursive: true });
  // The shared entrypoint logs its call and whether it has the game agent's token.
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR-word}`, in a script.
  writeFileSync(entrypoint, '#!/bin/sh\necho "shared [$*] token=${GAMESRV_AGENT_TOKEN-unset}"\n');
  chmodSync(entrypoint, 0o755);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(players: string | undefined, ...args: string[]) {
  const { SDTD_PLAYERS: _none, ...env } = process.env;
  const { status, stdout, stderr } = spawnSync(SH, [SCRIPT, ...args], {
    env: {
      ...env,
      ...(players !== undefined && { SDTD_PLAYERS: players }),
      OPSCREW_GAME_ROOT: root.replaceAll("\\", "/"),
      GAMESRV_AGENT_TOKEN: "worker-only",
    },
    encoding: "utf8",
  });
  return { status, stdout, stderr };
}
/** The game's arguments when LinuxGSM starts it with `args`; the stand-in game prints them. */
function launch(players: string | undefined, ...args: string[]): string[] {
  const game = run(players, "--launch-game", "printf", "%s\\n", ...args);
  expect({ ...game, stdout: "" }).toEqual({ status: 0, stdout: "", stderr: "" });
  return game.stdout.trimEnd().split("\n");
}

// Each case starts a few shells, slow on Windows.
describe("7 Days to Die's start step", { timeout: 60_000 }, () => {
  it("starts the game for Steam players only, unless the project says otherwise", () => {
    expect(launch("steam", "-quit", "-configfile=a b.xml")).toEqual([
      "-quit",
      "-configfile=a b.xml",
      ...STEAM,
    ]);
    expect(launch(undefined, "-quit")).toEqual(["-quit", ...STEAM]);
    expect(launch("", "-quit")).toEqual(["-quit", ...STEAM]);
  });

  it("starts it with crossplay when the project chooses that", () => {
    expect(launch("crossplay", "-quit")).toEqual(["-quit", ...CROSSPLAY]);
  });

  it("leaves an option of the owner's as it is", () => {
    expect(launch("steam", "-EACEnabled=true", "-serverplatforms=Steam")).toEqual([
      "-EACEnabled=true",
      "-serverplatforms=Steam",
      "-crossplatform=None",
      "-ServerAllowCrossplay=false",
    ]);
  });

  it("hands over to the shared entrypoint without the agent's token, and says who can join", () => {
    expect(run("steam").stdout).toBe(
      "OpsCrew: Steam players can join; Easy Anti-Cheat is off\nshared [] token=unset\n",
    );
    expect(run("crossplay").stdout).toContain("Steam and console players can join");
    expect(run("steam", "update").stdout).toBe("shared [update] token=unset\n");
  });

  it("refuses another value", () => {
    const { status, stdout, stderr } = run("everyone");
    expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
    expect(stderr).toContain("SDTD_PLAYERS has to be steam or crossplay");
  });
});
