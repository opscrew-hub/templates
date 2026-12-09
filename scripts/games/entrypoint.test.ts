import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/** The shared entrypoint the generator puts in every LinuxGSM game template. */
const SCRIPT = fileURLToPath(new URL("./opscrew-game-entrypoint.sh", import.meta.url));
const SH =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
    ? "C:\\Program Files\\Git\\bin\\sh.exe"
    : "sh";

/**
 * Stands in for LinuxGSM's entrypoint, `/app/entrypoint.sh`: logs each call (`start` when it has
 * no arguments) with the id applied at that moment, and ends an `update` with
 * `FAKE_UPDATE_STATUS`. With `FAKE_RUNS` set, a start keeps running until the file `stop` exists.
 * It also logs to `token.log` whether it got the game agent's token, OPSCREW_GAME_AGENT_TOKEN.
 */
const FAKE_LINUXGSM = [
  "#!/bin/bash",
  'call="$*"',
  'if [ -z "$call" ]; then call=start; fi',
  'applied=$(cat "$OPSCREW_GAME_ROOT/data/.opscrew-update-applied" 2>/dev/null)',
  'printf \'%s [applied: %s]\\n\' "$call" "$applied" >> "$OPSCREW_GAME_ROOT/calls.log"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR+set}`, in a script.
  'token="${OPSCREW_GAME_AGENT_TOKEN+set}"',
  'printf \'%s [token: %s]\\n\' "$call" "$token" >> "$OPSCREW_GAME_ROOT/token.log"',
  'if [ "$call" = update ]; then exit "$FAKE_UPDATE_STATUS"; fi',
  'if [ -n "$FAKE_RUNS" ]; then',
  '  while [ ! -e "$OPSCREW_GAME_ROOT/stop" ]; do /bin/sleep 0.05; done',
  "fi",
  "",
].join("\n");

/**
 * Stand-ins for the image's commands the liveness loop uses. `gosu <user> <command>…` runs the
 * command (as the user, in the image) and `sleep` sleeps a moment, so a test needn't wait 30
 * seconds; both log their calls, in order, to `loop.log`. `tmux -L <socket> …` logs its call to
 * `tmux.log` and prints the session names in the file `tmux/<socket>`; without that file it fails
 * as tmux does when no server runs on the socket.
 */
const FAKE_COMMANDS = {
  gosu: [
    "#!/bin/sh",
    'printf \'gosu %s\\n\' "$1" >> "$OPSCREW_GAME_ROOT/loop.log"',
    "shift",
    'exec "$@"',
  ],
  tmux: [
    "#!/bin/sh",
    'printf \'%s\\n\' "$*" >> "$OPSCREW_GAME_ROOT/tmux.log"',
    'if [ "$1" = -L ] && [ -f "$OPSCREW_GAME_ROOT/tmux/$2" ]; then',
    '  cat "$OPSCREW_GAME_ROOT/tmux/$2"',
    "  exit 0",
    "fi",
    'echo "no server running on $2" >&2',
    "exit 1",
  ],
  sleep: [
    "#!/bin/sh",
    'printf \'sleep %s\\n\' "$*" >> "$OPSCREW_GAME_ROOT/loop.log"',
    "exec /bin/sleep 0.1",
  ],
};

const roots: string[] = [];
const running: Promise<unknown>[] = [];

afterEach(async () => {
  for (const root of roots) writeFileSync(join(root, "stop"), "");
  await Promise.all(running.splice(0));
  // A liveness loop may still be ending (it ends within one round after its game), so retry.
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  }
});

/** A container's root: LinuxGSM's stand-in, its data folder and, given one, the update request. */
function container(files: { request?: string; applied?: string } = {}): string {
  const root = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "game-entrypoint-"));
  roots.push(root);
  mkdirSync(join(root, "app"));
  mkdirSync(join(root, "data"));
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "app", "entrypoint.sh"), FAKE_LINUXGSM);
  for (const [name, lines] of Object.entries(FAKE_COMMANDS)) {
    writeFileSync(join(root, "bin", name), `${lines.join("\n")}\n`, { mode: 0o755 });
  }
  if (files.request !== undefined) {
    mkdirSync(join(root, "opscrew-control"));
    writeFileSync(join(root, "opscrew-control", "update-request"), files.request);
  }
  if (files.applied !== undefined) {
    writeFileSync(join(root, "data", ".opscrew-update-applied"), files.applied);
  }
  return root;
}

/**
 * The arguments that run the entrypoint with the stand-ins first on the path. The path is set
 * inside the shell, because Git for Windows' `sh` puts its own folders first as it starts.
 */
function entrypoint(args: string[] = []): string[] {
  const path = 'PATH=$(cd -- "$OPSCREW_GAME_ROOT/bin" && pwd):$PATH; export PATH; exec sh "$@"';
  return ["-c", path, "sh", SCRIPT, ...args];
}

/** The container's environment: the variables the image sets. */
function environment(root: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    OPSCREW_GAME_ROOT: root.replaceAll("\\", "/"),
    // As the image sets them: docker-linuxgsm's Dockerfile, and the Valheim image's game.
    USER: "linuxgsm",
    LGSM_DATADIR: "/data/data",
    GAMESERVER: "vhserver",
    ...extra,
  };
}

/** The lines of the file `name` in the container's root, none when it doesn't exist. */
function lines(root: string, name: string): string[] {
  const path = join(root, name);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line !== "");
}

/** Starts the container: runs the entrypoint, then reads what LinuxGSM was asked and recorded. */
function start(
  root: string,
  options: { updateStatus?: number; args?: string[]; env?: Record<string, string> } = {},
) {
  const result = spawnSync(SH, entrypoint(options.args), {
    encoding: "utf8",
    env: environment(root, {
      FAKE_UPDATE_STATUS: String(options.updateStatus ?? 0),
      ...options.env,
    }),
  });
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    calls: lines(root, "calls.log"),
    applied: read(join(root, "data", ".opscrew-update-applied")),
  };
}

/**
 * Starts the container and keeps its game running. `stopped` settles once the container's process
 * has ended and closed its output, with its exit status and what it printed.
 */
function run(root: string) {
  const child = spawn(SH, entrypoint(), { env: environment(root, { FAKE_RUNS: "1" }) });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const stopped = new Promise<{ status: number | null; output: string }>((resolve) => {
    child.on("close", (status) => resolve({ status, output }));
  });
  running.push(stopped);
  return { stopped, stop: () => writeFileSync(join(root, "stop"), "") };
}

async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** How many times the liveness loop has waited. */
function waits(root: string): number {
  return lines(root, "loop.log").filter((line) => line.startsWith("sleep ")).length;
}

/**
 * Waits until the liveness loop has waited twice more (it waits before each round): the round
 * between those waits started after this call, so it saw the container as it is now.
 */
async function nextRounds(root: string): Promise<void> {
  const target = waits(root) + 2;
  for (const deadline = Date.now() + 30_000; waits(root) < target; ) {
    if (Date.now() > deadline) throw new Error("the liveness loop didn't go round");
    await pause(25);
  }
}

/** Waits until the liveness loop has gone quiet for 2 seconds, so it has ended. */
async function loopEnded(root: string): Promise<void> {
  let rounds = waits(root);
  for (let quietSince = Date.now(), deadline = Date.now() + 30_000; ; ) {
    await pause(100);
    const now = waits(root);
    if (now !== rounds) {
      rounds = now;
      quietSince = Date.now();
    } else if (Date.now() - quietSince >= 2_000) {
      return;
    }
    if (Date.now() > deadline) throw new Error("the liveness loop didn't end");
  }
}

/** Every file under `folder`, relative to it with `/`, sorted. */
function filesUnder(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(folder.length + 1)
        .replaceAll("\\", "/"),
    )
    .sort();
}

// Each case starts a shell or two, slow on Windows.
describe("the game templates' entrypoint", { timeout: 60_000 }, () => {
  it("starts the game without an update when there is no request", () => {
    const root = container();
    const started = start(root);
    expect(started).toMatchObject({ status: 0, calls: ["start [applied: ]"], applied: undefined });
    expect(started.output).toBe("");

    // The control folder is mounted, but no update was asked for yet.
    mkdirSync(join(root, "opscrew-control"));
    expect(start(root, { args: ["details"] })).toMatchObject({
      status: 0,
      calls: ["start [applied: ]", "details [applied: ]"],
      applied: undefined,
    });
  });

  it("runs LinuxGSM's update once for a new id, then records the id and starts the game", () => {
    const root = container({ request: "req-2026.12.07_1\n" });
    const started = start(root);
    expect(started).toMatchObject({
      status: 0,
      calls: ["update [applied: ]", "start [applied: req-2026.12.07_1]"],
      applied: "req-2026.12.07_1\n",
    });
    expect(started.output).toContain(
      "OpsCrew: running LinuxGSM's update for the update request req-2026.12.07_1",
    );

    const longest = `A${"b".repeat(127)}`;
    const next = container({ request: `${longest}\n`, applied: "req-2026.12.07_1\n" });
    expect(start(next)).toMatchObject({
      status: 0,
      calls: ["update [applied: req-2026.12.07_1]", `start [applied: ${longest}]`],
      applied: `${longest}\n`,
    });
  });

  it("drops the game agent's token before LinuxGSM runs, so the game and its mods never get it", () => {
    // The app's variables reach the game's container too; the token is the agent worker's.
    const env = { OPSCREW_GAME_AGENT_TOKEN: "the-agent-token" };
    const root = container({ request: "req-1\n" });
    expect(start(root, { env })).toMatchObject({ status: 0 });
    expect(lines(root, "token.log")).toEqual(["update [token: ]", "start [token: ]"]);
    expect(start(root, { env, args: ["details"] })).toMatchObject({ status: 0 });
    expect(lines(root, "token.log").at(-1)).toBe("details [token: ]");
  });

  it("doesn't update again for an id already applied", () => {
    const root = container({ request: "req-1\n" });
    start(root);
    const again = start(root);
    expect(again.calls).toEqual([
      "update [applied: ]",
      "start [applied: req-1]",
      "start [applied: req-1]",
    ]);
    expect(again).toMatchObject({ status: 0, applied: "req-1\n" });
    expect(again.output).toContain("the update request req-1 was applied already");
  });

  it("records the id even when the update fails, so a restart doesn't run it again", () => {
    const root = container({ request: "req-1\n" });
    const failed = start(root, { updateStatus: 7 });
    expect(failed).toMatchObject({
      status: 0,
      calls: ["update [applied: ]", "start [applied: req-1]"],
      applied: "req-1\n",
    });
    expect(failed.output).toContain("LinuxGSM's update failed (exit status 7)");
    expect(start(root).calls).toEqual([
      "update [applied: ]",
      "start [applied: req-1]",
      "start [applied: req-1]",
    ]);
  });

  it("ignores and logs an id that doesn't match the pattern, and never runs the file's text", () => {
    const injections = [
      '$(touch "$OPSCREW_GAME_ROOT/pwned")\n',
      '`touch "$OPSCREW_GAME_ROOT/pwned"`\n',
      'req-1; touch "$OPSCREW_GAME_ROOT/pwned"\n',
    ];
    const others = [
      "",
      "\n",
      ".req-1\n",
      "-req-1\n",
      "req 1\n",
      "req/1\n",
      "req-1\nreq-2\n",
      " req-1\n",
      `A${"b".repeat(128)}\n`,
      "req-é\n",
    ];
    for (const request of [...injections, ...others]) {
      const root = container({ request, applied: "req-0\n" });
      const started = start(root);
      expect(started, JSON.stringify(request)).toMatchObject({
        status: 0,
        calls: ["start [applied: req-0]"],
        applied: "req-0\n",
      });
      expect(started.output, JSON.stringify(request)).toContain(
        "OpsCrew: the update request doesn't hold a valid request id",
      );
      expect(existsSync(join(root, "pwned")), JSON.stringify(request)).toBe(false);
      if (injections.includes(request)) expect(started.output).not.toContain("touch");
    }
  });
});

describe("the game templates' liveness file", { timeout: 120_000 }, () => {
  const LONG_AGO = new Date("2026-01-01T00:00:00Z");

  it("is renewed while LinuxGSM's session runs, and left as it is once the session stops", async () => {
    const root = container();
    const alive = join(root, "data", ".opscrew-alive");
    const game = run(root);

    // Before the game's first start: LinuxGSM has no id for its socket yet, and nothing is written.
    await nextRounds(root);
    expect(existsSync(alive)).toBe(false);
    // A socket's id, but no tmux server on it yet.
    mkdirSync(join(root, "data", "data"));
    writeFileSync(join(root, "data", "data", "vhserver.uid"), "1a2b3c4d\n");
    await nextRounds(root);
    expect(existsSync(alive)).toBe(false);

    // The game runs: its socket lists its session, so the file is written and kept fresh.
    mkdirSync(join(root, "tmux"));
    writeFileSync(join(root, "tmux", "vhserver-1a2b3c4d"), "vhserver\n");
    await nextRounds(root);
    expect(readFileSync(alive, "utf8")).toBe("alive\n");
    utimesSync(alive, LONG_AGO, LONG_AGO);
    await nextRounds(root);
    expect(statSync(alive).mtimeMs).toBeGreaterThan(LONG_AGO.getTime());

    // The game crashed: the socket lists another session only, so the file keeps the time the game
    // was last seen running.
    writeFileSync(join(root, "tmux", "vhserver-1a2b3c4d"), "vhserver-old\n");
    await nextRounds(root);
    utimesSync(alive, LONG_AGO, LONG_AGO);
    await nextRounds(root);
    expect(statSync(alive).mtimeMs).toBe(LONG_AGO.getTime());
    // Its tmux server is gone too.
    rmSync(join(root, "tmux", "vhserver-1a2b3c4d"));
    await nextRounds(root);
    expect(statSync(alive).mtimeMs).toBe(LONG_AGO.getTime());
    expect(readFileSync(alive, "utf8")).toBe("alive\n");

    // It waits 30 seconds before each round, the first too, so no process of the game's user runs
    // while LinuxGSM's entrypoint changes that user. Each round runs as the game's user, only lists
    // the sessions, and writes only that file.
    const loop = lines(root, "loop.log");
    expect(loop[0]).toBe("sleep 30");
    expect(new Set(loop)).toEqual(new Set(["sleep 30", "gosu linuxgsm"]));
    expect(new Set(lines(root, "tmux.log"))).toEqual(
      new Set(["-L vhserver-1a2b3c4d list-sessions -F #{session_name}"]),
    );
    expect(filesUnder(join(root, "data"))).toEqual([".opscrew-alive", "data/vhserver.uid"]);

    // It never stopped the game, holds none of the container's output and ends with the game.
    expect(existsSync(join(root, "stop"))).toBe(false);
    game.stop();
    expect(await game.stopped).toEqual({ status: 0, output: "" });
    expect(lines(root, "calls.log")).toEqual(["start [applied: ]"]);
    await loopEnded(root);
  });
});
