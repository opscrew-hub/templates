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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/** The shared entrypoint the generator puts in every LinuxGSM game template. */
const SCRIPT = fileURLToPath(new URL("./opscrew-game-entrypoint.sh", import.meta.url));
/** FiveM's start step, which hands over to the shared entrypoint. */
const FIVEM_STEP = fileURLToPath(new URL("./start-steps/fivem.sh", import.meta.url));
const SH =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
    ? "C:\\Program Files\\Git\\bin\\sh.exe"
    : "sh";

/**
 * Stands in for LinuxGSM's entrypoint, `/app/entrypoint.sh`: logs each call (`start` when it has
 * no arguments) with the id applied at that moment, and ends an `update` with
 * `FAKE_UPDATE_STATUS`. Its `auto-install` ends with `FAKE_INSTALL_STATUS`, and installs the game
 * (a server.cfg in serverfiles, unless there is one, as LinuxGSM does) only when that is 0. With
 * `FAKE_INSTALL_CUT` set, it leaves half a game and kills the script that called it, as a server
 * that restarts does. With `FAKE_RUNS` set, a start keeps running
 * until the file `stop` exists, in a process of its own as LinuxGSM's entrypoint-user.sh is, whose
 * id it writes to `user.pid`; its exit status is that process's. It also logs to `token.log` whether
 * it got the game agent's token, GAMESRV_AGENT_TOKEN. An `update` installs what the folder `next`
 * holds, if there is one.
 *
 * As LinuxGSM does, an install writes Bedrock's two lists anew each time, also one that is cut off
 * or fails; fetches FiveM's resources only where there is no such folder, then writes its version
 * file; and copies Minecraft's and PaperMC's jar (`FAKE_JAR`, a whole one by default) over the old
 * one, ending with 0 whatever came of it. With `FAKE_HALF` set, an install that is cut off or fails
 * leaves half of FiveM's resources, where there are none.
 */
const FAKE_LINUXGSM = [
  "#!/bin/bash",
  'call="$*"',
  'if [ -z "$call" ]; then call=start; fi',
  'applied=$(cat "$OPSCREW_GAME_ROOT/data/.opscrew-update-applied" 2>/dev/null)',
  'printf \'%s [applied: %s]\\n\' "$call" "$applied" >> "$OPSCREW_GAME_ROOT/calls.log"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR+set}`, in a script.
  'token="${GAMESRV_AGENT_TOKEN+set}"',
  'printf \'%s [token: %s]\\n\' "$call" "$token" >> "$OPSCREW_GAME_ROOT/token.log"',
  'if [ "$call" = update ]; then',
  '  if [ -d "$OPSCREW_GAME_ROOT/next" ]; then cp -R "$OPSCREW_GAME_ROOT/next/." "$OPSCREW_GAME_ROOT/data"; fi',
  '  exit "$FAKE_UPDATE_STATUS"',
  "fi",
  'if [ "$call" = auto-install ]; then',
  '  data="$OPSCREW_GAME_ROOT/data"',
  '  if [ "$GAMESERVER" = mcbserver ]; then',
  '    mkdir -p "$data/serverfiles"',
  '    for name in allowlist permissions; do echo "[]" > "$data/serverfiles/$name.json"; done',
  "  fi",
  '  if [ -n "$FAKE_HALF" ] && [ ! -d "$data/serverfiles/resources" ]; then',
  '    mkdir -p "$data/serverfiles/resources/chat"',
  '    echo ha > "$data/serverfiles/resources/chat/b.lua"',
  "  fi",
  'if [ -n "$FAKE_INSTALL_CUT" ]; then',
  '  mkdir -p "$OPSCREW_GAME_ROOT/data/serverfiles"',
  "  printf 'half' > \"$OPSCREW_GAME_ROOT/data/serverfiles/game.pak\"",
  '  kill -9 "$PPID"',
  "  exit 137",
  "fi",
  '  if [ "$FAKE_INSTALL_STATUS" = 0 ]; then',
  '    mkdir -p "$OPSCREW_GAME_ROOT/data/serverfiles"',
  '    cfg="$OPSCREW_GAME_ROOT/data/serverfiles/server.cfg"',
  '    [ -e "$cfg" ] || printf \'# installed by LinuxGSM\\n\' > "$cfg"',
  "    printf 'whole' > \"$OPSCREW_GAME_ROOT/data/serverfiles/game.pak\"",
  '    case "$GAMESERVER" in',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR:-whole}`, in a script.
  '      mcserver) printf "${FAKE_JAR:-whole}" > "$data/serverfiles/minecraft_server.jar" ;;',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR:-whole}`, in a script.
  '      pmcserver) printf "${FAKE_JAR:-whole}" > "$data/serverfiles/paper.jar" ;;',
  "      fivemserver)",
  '        if [ ! -d "$data/serverfiles/resources" ]; then',
  '          mkdir -p "$data/serverfiles/resources/chat" "$data/data"',
  '          for name in a b; do echo whole > "$data/serverfiles/resources/chat/$name.lua"; done',
  "        fi",
  '        echo 1 > "$data/data/fivemserver-fivem-version" ;;',
  "    esac",
  "  fi",
  '  exit "$FAKE_INSTALL_STATUS"',
  "fi",
  'if [ -n "$FAKE_RUNS" ]; then',
  '  (while [ ! -e "$OPSCREW_GAME_ROOT/stop" ]; do /bin/sleep 0.05; done) &',
  '  printf \'%s\\n\' "$!" > "$OPSCREW_GAME_ROOT/user.pid"',
  '  wait "$!"',
  "fi",
  "",
].join("\n");

/**
 * Stands in for the mod install script GameSrv renders, `/opt/gamesrv/mods.sh`: logs to
 * `calls.log` the user it runs as (OPSCREW_AS, which the stand-in `gosu` sets) and whether the
 * game was installed as it ran, to `token.log` whether it got the game agent's token, and keeps a
 * copy of server.cfg as it found it in `seen.cfg`. With `FAKE_MODS_STATUS` other than 0 it fails
 * as the script's `fail` does: its reason on its own output, then that status.
 */
const FAKE_MODS = [
  "#!/bin/sh",
  'cfg="$OPSCREW_GAME_ROOT/data/serverfiles/server.cfg"',
  'if [ -f "$cfg" ]; then installed=yes; cp "$cfg" "$OPSCREW_GAME_ROOT/seen.cfg"; else installed=no; fi',
  'printf \'mods [as: %s] [installed: %s]\\n\' "$OPSCREW_AS" "$installed" >> "$OPSCREW_GAME_ROOT/calls.log"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR+set}`, in a script.
  'printf \'mods [token: %s]\\n\' "${GAMESRV_AGENT_TOKEN+set}" >> "$OPSCREW_GAME_ROOT/token.log"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR:-0}`, in a script.
  'if [ "${FAKE_MODS_STATUS:-0}" != 0 ]; then',
  "  printf 'GameSrv mods: the pinned file could not be downloaded.\\n' >&2",
  '  exit "$FAKE_MODS_STATUS"',
  "fi",
  "",
].join("\n");

/** The mod install script's line in `calls.log`: run as the game's user, after the install. */
const MODS = "mods [as: linuxgsm] [installed: yes]";

/**
 * Stand-ins for the image's commands the entrypoint uses. `gosu <user> <command>…` runs the
 * command (as the user, in the image; here with OPSCREW_AS set to the user) and `sleep` sleeps a
 * moment, so a test needn't wait 30 seconds; both log their calls (gosu's with its user and the
 * command's file name), in order, to `loop.log`. `tmux -L <socket> …` logs its call to `tmux.log`
 * and prints the session names in the file `tmux/<socket>`; without that file it fails as tmux
 * does when no server runs on the socket. `pgrep` finds LinuxGSM's process of the game's user, by
 * the id in `user.pid`, unless the file `preparing` exists, and its `tail` once the file `tail`
 * exists; with `-u linuxgsm` it searches the command lines in the file `processes` (`-f`) or the
 * process names in the file `names`. `chown`, which FiveM's start step runs, only logs its
 * call: tests don't run as root. `unzip -p <jar> version.json` prints the stand-in jar itself,
 * `unzip -tqq <jar>` passes a jar that says `whole`, and `jq` runs the one filter the entrypoint
 * has.
 */
const FAKE_COMMANDS = {
  gosu: [
    "#!/bin/sh",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${2##*/}`, in a script.
    'printf \'gosu %s %s\\n\' "$1" "${2##*/}" >> "$OPSCREW_GAME_ROOT/loop.log"',
    "OPSCREW_AS=$1; export OPSCREW_AS",
    "shift",
    'exec "$@"',
  ],
  unzip: [
    "#!/bin/sh",
    'if [ "$1" = -tqq ]; then exec grep -q whole "$2"; fi',
    '[ "$1 $3" = "-p version.json" ] && exec cat -- "$2"',
  ],
  jq: [
    "#!/bin/sh",
    '[ "$*" = "-r .id // empty" ] || exit 2',
    `exec node -e 'const { id } = JSON.parse(require("fs").readFileSync(0, "utf8")); if (id) console.log(id)'`,
  ],
  chown: ["#!/bin/sh", 'printf \'%s\\n\' "$*" >> "$OPSCREW_GAME_ROOT/chown.log"'],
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
  pgrep: [
    "#!/bin/sh",
    'if [ "$1 $2" = "-u linuxgsm" ]; then',
    "  shift 2",
    '  if [ "$1" = -f ]; then',
    '    grep -Eq -- "$2" "$OPSCREW_GAME_ROOT/processes" 2>/dev/null',
    '  elif [ "$1" = -x ]; then',
    '    grep -Eqx -- "$2" "$OPSCREW_GAME_ROOT/names" 2>/dev/null',
    "  else",
    '    grep -Eq -- "$1" "$OPSCREW_GAME_ROOT/names" 2>/dev/null',
    "  fi",
    "  exit",
    "fi",
    'case "$3 $4" in',
    '  "-f entrypoint-user.sh") [ ! -e "$OPSCREW_GAME_ROOT/preparing" ] && cat "$OPSCREW_GAME_ROOT/user.pid" ;;',
    '  "-x tail") [ "$2" = "$(cat "$OPSCREW_GAME_ROOT/user.pid")" ] && [ -e "$OPSCREW_GAME_ROOT/tail" ] ;;',
    "  *) exit 2 ;;",
    "esac",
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

/**
 * A container's root: LinuxGSM's stand-in, its data folder with the game installed (unless
 * `installed` is false), the mod install script's stand-in and, given one, the update request.
 */
function container(
  files: { request?: string; applied?: string; installed?: boolean } = {},
): string {
  const root = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "game-entrypoint-"));
  roots.push(root);
  mkdirSync(join(root, "app"));
  mkdirSync(join(root, "data"));
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "var"));
  mkdirSync(join(root, "opt", "gamesrv"), { recursive: true });
  writeFileSync(join(root, "app", "entrypoint.sh"), FAKE_LINUXGSM);
  writeFileSync(join(root, "opt", "gamesrv", "mods.sh"), FAKE_MODS, { mode: 0o755 });
  if (files.installed !== false) {
    mkdirSync(join(root, "data", "serverfiles"));
    writeFileSync(join(root, "data", "serverfiles", "server.cfg"), "# installed by LinuxGSM\n");
  }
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
function entrypoint(args: string[] = [], script = SCRIPT): string[] {
  const path = 'PATH=$(cd -- "$OPSCREW_GAME_ROOT/bin" && pwd):$PATH; export PATH; exec sh "$@"';
  return ["-c", path, "sh", script, ...args];
}

/** The container's environment: the variables the image sets. */
function environment(root: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    OPSCREW_GAME_ROOT: root.replaceAll("\\", "/"),
    // As the image sets them: docker-linuxgsm's Dockerfile, and the Valheim image's game.
    USER: "linuxgsm",
    LGSM_DATADIR: "/data/data",
    LGSM_SERVERFILES: "/data/serverfiles",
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
  options: {
    updateStatus?: number;
    installStatus?: number;
    modsStatus?: number;
    args?: string[];
    env?: Record<string, string>;
    script?: string;
  } = {},
) {
  const result = spawnSync(SH, entrypoint(options.args, options.script), {
    encoding: "utf8",
    env: environment(root, {
      FAKE_UPDATE_STATUS: String(options.updateStatus ?? 0),
      FAKE_INSTALL_STATUS: String(options.installStatus ?? 0),
      FAKE_MODS_STATUS: String(options.modsStatus ?? 0),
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
describe("the game templates' entrypoint", { timeout: 120_000 }, () => {
  it("starts the game without an update when there is no request", () => {
    const root = container();
    const started = start(root);
    expect(started).toMatchObject({
      status: 0,
      calls: [MODS, "start [applied: ]"],
      applied: undefined,
    });
    expect(started.output).toBe("");

    // The control folder is mounted, but no update was asked for yet.
    mkdirSync(join(root, "opscrew-control"));
    expect(start(root, { args: ["details"] })).toMatchObject({
      status: 0,
      calls: [MODS, "start [applied: ]", "details [applied: ]"],
      applied: undefined,
    });
  });

  it("keeps passwords out of the container's log, and leaves the rest and the exit code", () => {
    const root = container();
    // LinuxGSM's colours, and a letter in another encoding.
    const printed = [
      "\\033[94mMaxplayers:\\t\\033[0m70",
      "\\033[94mServer password:\\t\\033[0mfixture one",
      "\\033[94mAdmin password:\\t\\033[0mfixt\\351ure",
      "Server password enabled:\\ttrue",
      "./game -name 'My server' -password fixture -port 1",
      './game +rcon.password "fixture two" +server.tags x',
      '"Map?listen?ServerAdminPassword=fixt\\351ure?Port=1 -log"',
    ];
    writeFileSync(
      join(root, "app", "entrypoint.sh"),
      `#!/bin/bash\nprintf '%b\\n' ${printed.map((line) => `'${line.replaceAll("'", "'\\''")}'`).join(" ")}\necho failed >&2\nexit 7\n`,
    );
    const started = start(root);
    expect(started.status).toBe(7);
    expect(started.output.split("\n")).toEqual([
      "\u001b[94mMaxplayers:\t\u001b[0m70",
      "\u001b[94mServer password: [hidden]",
      "\u001b[94mAdmin password: [hidden]",
      "Server password enabled:\ttrue",
      "./game -name 'My server' -password [hidden] -port 1",
      "./game +rcon.password [hidden] +server.tags x",
      '"Map?listen?ServerAdminPassword=[hidden]?Port=1 -log"',
      "failed",
      "",
    ]);
  });

  it("doesn't start the game when it can't hide them", () => {
    const root = container();
    writeFileSync(join(root, "bin", "mkfifo"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const started = start(root);
    expect(started).toMatchObject({ status: 1, calls: [MODS] });
    expect(started.output).toContain("the pipe that keeps passwords out of this log");
    // A LinuxGSM command needs none.
    expect(start(root, { args: ["update"] }).status).toBe(0);
  });

  it("runs LinuxGSM's update once for a new id, then records the id and starts the game", () => {
    const root = container({ request: "req-2026.12.07_1\n" });
    const started = start(root);
    expect(started).toMatchObject({
      status: 0,
      calls: ["update [applied: ]", MODS, "start [applied: req-2026.12.07_1]"],
      applied: "req-2026.12.07_1\n",
    });
    expect(started.output).toContain(
      "OpsCrew: running LinuxGSM's update for the update request req-2026.12.07_1",
    );

    const longest = `A${"b".repeat(127)}`;
    const next = container({ request: `${longest}\n`, applied: "req-2026.12.07_1\n" });
    expect(start(next)).toMatchObject({
      status: 0,
      calls: ["update [applied: req-2026.12.07_1]", MODS, `start [applied: ${longest}]`],
      applied: `${longest}\n`,
    });
  });

  it("drops the game agent's token before LinuxGSM runs, so the game and its mods never get it", () => {
    // The app's variables reach the game's container too; the token is the agent worker's.
    const env = { GAMESRV_AGENT_TOKEN: "the-agent-token" };
    const root = container({ request: "req-1\n" });
    expect(start(root, { env })).toMatchObject({ status: 0 });
    expect(lines(root, "token.log")).toEqual([
      "update [token: ]",
      "mods [token: ]",
      "start [token: ]",
    ]);
    expect(start(root, { env, args: ["details"] })).toMatchObject({ status: 0 });
    expect(lines(root, "token.log").at(-1)).toBe("details [token: ]");
  });

  it("doesn't update again for an id already applied", () => {
    const root = container({ request: "req-1\n" });
    start(root);
    const again = start(root);
    expect(again.calls).toEqual([
      "update [applied: ]",
      MODS,
      "start [applied: req-1]",
      MODS,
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
      calls: ["update [applied: ]", MODS, "start [applied: req-1]"],
      applied: "req-1\n",
    });
    expect(failed.output).toContain("LinuxGSM's update failed (exit status 7)");
    expect(start(root).calls).toEqual([
      "update [applied: ]",
      MODS,
      "start [applied: req-1]",
      MODS,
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
        calls: [MODS, "start [applied: req-0]"],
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

describe("the game templates' mod install script", { timeout: 120_000 }, () => {
  it("runs after LinuxGSM's install at a first start, as the game's user, then the game starts", () => {
    const root = container({ installed: false });
    const started = start(root);
    expect(started).toMatchObject({
      status: 0,
      calls: ["auto-install [applied: ]", MODS, "start [applied: ]"],
    });
    expect(started.output).toContain("OpsCrew: installing the game before its first start");
    // The build was written, and the script ran and ended, before the liveness loop started.
    expect(lines(root, "loop.log").slice(0, 2)).toEqual([
      "gosu linuxgsm sh",
      "gosu linuxgsm mods.sh",
    ]);
  });

  it("runs at every later start, without an install", () => {
    const root = container();
    start(root);
    expect(start(root)).toMatchObject({
      status: 0,
      calls: [MODS, "start [applied: ]", MODS, "start [applied: ]"],
      output: "",
    });
  });

  it("runs after the update an update request asks for", () => {
    const root = container({ request: "req-1\n" });
    expect(start(root).calls).toEqual(["update [applied: ]", MODS, "start [applied: req-1]"]);
  });

  it("stops the start when it fails: the game never starts without its mods", () => {
    const root = container();
    const failed = start(root, { modsStatus: 1 });
    expect(failed).toMatchObject({ status: 1, calls: [MODS] });
    // The script's own reason, then the entrypoint's.
    expect(failed.output).toContain("GameSrv mods: the pinned file could not be downloaded.");
    expect(failed.output).toContain(
      "OpsCrew: the game didn't start because its mods didn't install",
    );
    // No liveness loop either.
    expect(lines(root, "loop.log")).toEqual(["gosu linuxgsm sh", "gosu linuxgsm mods.sh"]);
  });

  it("stops the start, without running the script, when LinuxGSM's first install fails", () => {
    const root = container({ installed: false });
    const failed = start(root, { installStatus: 5 });
    expect(failed).toMatchObject({ status: 1, calls: ["auto-install [applied: ]"] });
    expect(failed.output).toContain(
      "OpsCrew: LinuxGSM's install failed (exit status 5), so the game didn't start",
    );
    expect(lines(root, "loop.log")).toEqual([]);
    expect(start(root).calls).toEqual([
      "auto-install [applied: ]",
      "auto-install [applied: ]",
      MODS,
      "start [applied: ]",
    ]);
  });

  describe("when LinuxGSM's first install is cut off", () => {
    const MARK = ".opscrew-installing";
    const game = (root: string, name: string) => join(root, "data", "serverfiles", name);

    it("installs again at the next start, then starts the game, and never installs after that", () => {
      const root = container({ installed: false });
      start(root, { env: { FAKE_INSTALL_CUT: "1" } });
      expect(lines(root, "calls.log")).toEqual(["auto-install [applied: ]"]);
      expect(readFileSync(game(root, "game.pak"), "utf8")).toBe("half");
      expect(existsSync(join(root, "data", MARK))).toBe(true);
      // Half a download in LinuxGSM's own folder, which it would take for a whole one.
      mkdirSync(join(root, "app", "lgsm", "tmp"), { recursive: true });
      writeFileSync(join(root, "app", "lgsm", "tmp", "game.tar.xz"), "half");

      const next = start(root);
      expect(next).toMatchObject({
        status: 0,
        calls: ["auto-install [applied: ]", "auto-install [applied: ]", MODS, "start [applied: ]"],
      });
      expect(next.output).toContain("OpsCrew: the game's first install didn't finish");
      expect(readFileSync(game(root, "game.pak"), "utf8")).toBe("whole");
      expect(existsSync(join(root, "app", "lgsm", "tmp", "game.tar.xz"))).toBe(false);
      expect(existsSync(join(root, "data", MARK))).toBe(false);

      expect(start(root).calls.slice(4)).toEqual([MODS, "start [applied: ]"]);
    });

    it("keeps an owner's files when it runs again", () => {
      const root = container({ installed: false });
      start(root, { env: { FAKE_INSTALL_CUT: "1" } });
      mkdirSync(game(root, "saves"));
      writeFileSync(game(root, "saves/world.db"), "the owner's world");
      writeFileSync(game(root, "server.cfg"), "# the owner's\n");

      expect(start(root).status).toBe(0);
      expect(readFileSync(game(root, "saves/world.db"), "utf8")).toBe("the owner's world");
      expect(readFileSync(game(root, "server.cfg"), "utf8")).toBe("# the owner's\n");
      expect(readFileSync(game(root, "game.pak"), "utf8")).toBe("whole");
    });

    it("installs again after an install that failed halfway", () => {
      const root = container({ installed: false });
      expect(start(root, { installStatus: 5 }).status).toBe(1);
      mkdirSync(join(root, "data", "serverfiles"));
      writeFileSync(game(root, "game.pak"), "half");
      expect(start(root).status).toBe(0);
      expect(readFileSync(game(root, "game.pak"), "utf8")).toBe("whole");
      expect(existsSync(join(root, "data", MARK))).toBe(false);
    });

    it("counts an install that LinuxGSM completed with warnings as finished", () => {
      const root = container({ installed: false });
      expect(start(root, { installStatus: 3 }).calls.at(-1)).toBe("start [applied: ]");
      expect(existsSync(join(root, "data", MARK))).toBe(false);
    });

    it("says how to start the game as it is when an install fails", () => {
      const root = container({ installed: false });
      expect(start(root, { installStatus: 5 }).output).toContain(
        "remove the folder /data/.opscrew-installing to start it as it is",
      );
    });

    it("installs before it runs a waiting update request, and records the id once that succeeded", () => {
      const root = container({ request: "req-1\n" });
      mkdirSync(join(root, "data", MARK));
      const failed = start(root, { installStatus: 5 });
      expect(failed).toMatchObject({ status: 1, calls: ["auto-install [applied: ]"] });
      expect(failed.applied).toBeUndefined();

      const next = start(root);
      expect(next.calls.slice(1)).toEqual([
        "auto-install [applied: ]",
        MODS,
        "start [applied: req-1]",
      ]);
      expect(next).toMatchObject({ status: 0, applied: "req-1\n" });
      expect(next.output).toContain("which brings the latest build too");
    });

    it.each([
      ["mcserver", "minecraft_server.jar"],
      ["pmcserver", "paper.jar"],
    ])("counts an install of %s that left half a jar as failed", (server, jar) => {
      const root = container({ installed: false });
      const env = { GAMESERVER: server };
      const half = start(root, { env: { ...env, FAKE_JAR: "half" } });
      expect(half).toMatchObject({ status: 1, calls: ["auto-install [applied: ]"] });
      expect(half.output).toContain(`${jar} is missing or incomplete`);
      expect(half.output).toContain("the install isn't complete, so the game didn't start");
      expect(half.output).not.toContain("exit status");
      expect(existsSync(join(root, "data", MARK))).toBe(true);

      expect(start(root, { env })).toMatchObject({ status: 0 });
      expect(readFileSync(game(root, jar), "utf8")).toBe("whole");
      expect(existsSync(join(root, "data", MARK))).toBe(false);
    });

    it.each(["mcserver", "pmcserver"])("removes only an empty server.properties (%s)", (server) => {
      const env = { GAMESERVER: server };
      for (const text of ["", "motd=mine\n"]) {
        const root = container({ installed: false });
        start(root, { env, installStatus: 5 });
        mkdirSync(join(root, "data", "serverfiles"));
        writeFileSync(game(root, "server.properties"), text);
        expect(start(root, { env }).status).toBe(0);
        expect(existsSync(game(root, "server.properties"))).toBe(text !== "");
      }
    });

    describe("on Bedrock", () => {
      const env = { GAMESERVER: "mcbserver" };
      const ASIDE = ".opscrew-bedrock-lists";
      const LISTS = ["allowlist.json", "permissions.json"];
      const read = (root: string) => LISTS.map((name) => readFileSync(game(root, name), "utf8"));
      /** A container whose first install failed, and whose owner then edited both lists. */
      function edited(): string {
        const root = container({ installed: false });
        start(root, { env, installStatus: 5 });
        for (const name of LISTS) writeFileSync(game(root, name), `the owner's ${name}`);
        return root;
      }
      const OWNERS = LISTS.map((name) => `the owner's ${name}`);

      it("keeps the owner's allowlist and permissions over the next install", () => {
        const root = edited();
        expect(start(root, { env, installStatus: 5 }).status).toBe(1);
        expect(read(root)).toEqual(OWNERS);
        expect(start(root, { env }).status).toBe(0);
        expect(read(root)).toEqual(OWNERS);
        expect(existsSync(join(root, "data", ASIDE))).toBe(false);
      });

      it("keeps them when that install is cut off too", () => {
        const root = edited();
        start(root, { env: { ...env, FAKE_INSTALL_CUT: "1" } });
        expect(read(root)).toEqual(["[]\n", "[]\n"]);
        expect(start(root, { env }).status).toBe(0);
        expect(read(root)).toEqual(OWNERS);
        expect(existsSync(join(root, "data", ASIDE))).toBe(false);
      });

      it("keeps a list edited after an install that was cut off, and says which it kept", () => {
        const root = edited();
        start(root, { env: { ...env, FAKE_INSTALL_CUT: "1" } });
        writeFileSync(game(root, "allowlist.json"), "edited since");
        const later = new Date(Date.now() + 60_000);
        utimesSync(game(root, "allowlist.json"), later, later);
        const next = start(root, { env });
        expect(next.status).toBe(0);
        expect(read(root)).toEqual(["edited since", "the owner's permissions.json"]);
        expect(next.output).toContain("OpsCrew: kept allowlist.json as it was edited since");
        expect(next.output).toContain("OpsCrew: put permissions.json back as it was before");
      });

      it("takes LinuxGSM's list for one a full disk left empty", () => {
        const root = edited();
        writeFileSync(game(root, "allowlist.json"), "");
        expect(start(root, { env }).status).toBe(0);
        expect(read(root)).toEqual(["[]\n", "the owner's permissions.json"]);
      });
    });

    it("leaves a game without the mark as it is, however little of it there is", () => {
      const root = container({ installed: false });
      mkdirSync(join(root, "data", "serverfiles"));
      writeFileSync(game(root, "game.pak"), "half");
      expect(start(root).calls).toEqual([
        "mods [as: linuxgsm] [installed: no]",
        "start [applied: ]",
      ]);
      expect(readFileSync(game(root, "game.pak"), "utf8")).toBe("half");
      expect(existsSync(join(root, "data", MARK))).toBe(false);
    });
  });

  it("runs neither the install nor the script for a command with arguments", () => {
    const root = container({ installed: false });
    expect(start(root, { args: ["details"] })).toMatchObject({
      status: 0,
      calls: ["details [applied: ]"],
    });
    const installed = container();
    expect(start(installed, { args: ["update"] })).toMatchObject({
      status: 0,
      calls: ["update [applied: ]"],
    });
    for (const folder of [root, installed]) {
      expect(lines(folder, "loop.log")).not.toContain("gosu linuxgsm mods.sh");
    }
  });

  describe("on FiveM", () => {
    /** A FiveM container: its start step first, handing over to the shared entrypoint. */
    function fivem(): string {
      const root = container({ installed: false });
      mkdirSync(join(root, "usr", "local", "bin"), { recursive: true });
      writeFileSync(
        join(root, "usr", "local", "bin", "opscrew-game-entrypoint.sh"),
        readFileSync(SCRIPT),
        { mode: 0o755 },
      );
      return root;
    }
    const env = { FIVEM_LICENSE_KEY: "fixture-license-value-1", GAMESERVER: "fivemserver" };

    it("installs, adds the license lines, then runs the script, then starts the game", () => {
      const root = fivem();
      const started = start(root, { script: FIVEM_STEP, env });
      expect(started).toMatchObject({
        status: 0,
        calls: ["auto-install [applied: ]", MODS, "start [applied: ]"],
      });
      // The script found server.cfg with the start step's lines already in it.
      expect(readFileSync(join(root, "seen.cfg"), "utf8")).toBe(
        [
          "# installed by LinuxGSM",
          "# OpsCrew: FXServer reads the Cfx.re license key from the vault at each start; keep these lines.",
          'sv_licenseKey "from-vault"',
          "exec /run/opscrew-fivem/license.cfg",
          "",
        ].join("\n"),
      );
    });

    it("tries the install once more after the start step's install failed, then stops", () => {
      const root = fivem();
      const failed = start(root, { script: FIVEM_STEP, env, installStatus: 5 });
      expect(failed).toMatchObject({
        status: 1,
        calls: ["auto-install [applied: ]", "auto-install [applied: ]"],
      });
      expect(failed.output).toContain(
        "OpsCrew: LinuxGSM's install failed (exit status 5), so the game didn't start",
      );
      // The second try starts without the files LinuxGSM downloaded for itself in the first.
      expect(lines(root, "loop.log")).toEqual(["gosu linuxgsm sh"]);
    });

    it("installs again after an install that was cut off, and adds the license lines then", () => {
      const root = fivem();
      start(root, { script: FIVEM_STEP, env: { ...env, FAKE_INSTALL_CUT: "1" } });
      expect(lines(root, "calls.log")).toEqual(["auto-install [applied: ]"]);

      const next = start(root, { script: FIVEM_STEP, env });
      expect(next).toMatchObject({
        status: 0,
        calls: ["auto-install [applied: ]", "auto-install [applied: ]", MODS, "start [applied: ]"],
      });
      expect(readFileSync(join(root, "seen.cfg"), "utf8")).toContain('sv_licenseKey "from-vault"');
      expect(existsSync(join(root, "data", ".opscrew-installing"))).toBe(false);
    });

    describe("when the install was cut off while its base resources unpacked", () => {
      const ASIDE = "data/.opscrew-fivem-resources";
      const aside = (root: string) =>
        readdirSync(join(root, "data"))
          .filter((name) => name.startsWith(".opscrew-fivem-resources"))
          .sort();
      const VERSION = "data/data/fivemserver-fivem-version";
      const file = (root: string, name: string) => join(root, "data/serverfiles/resources", name);
      const read = (root: string, name: string) => readFileSync(file(root, name), "utf8");
      /** The mark, and a resources folder with one of its two files and one of the owner's. */
      function cut(): string {
        const root = fivem();
        mkdirSync(join(root, "data", ".opscrew-installing"));
        mkdirSync(file(root, "chat"), { recursive: true });
        mkdirSync(file(root, "own"));
        writeFileSync(file(root, "chat/a.lua"), "whole\n");
        writeFileSync(file(root, "own/mine.lua"), "the owner's");
        return root;
      }
      const whole = (root: string) => {
        expect(read(root, "chat/a.lua")).toBe("whole\n");
        expect(read(root, "chat/b.lua")).toBe("whole\n");
        expect(read(root, "own/mine.lua")).toBe("the owner's");
      };

      it.each([
        ["the start step", FIVEM_STEP],
        ["the shared entrypoint", SCRIPT],
      ])("fetches them again and puts the owner's back, from %s", (_name, script) => {
        const root = cut();
        expect(start(root, { script, env }).status).toBe(0);
        whole(root);
        expect(aside(root)).toEqual([]);
      });

      it("keeps the folder it set aside when a file in it differs", () => {
        const root = cut();
        writeFileSync(file(root, "chat/a.lua"), "ha");
        const next = start(root, { script: FIVEM_STEP, env });
        whole(root);
        expect(aside(root)).toEqual([".opscrew-fivem-resources.1-kept"]);
        expect(readFileSync(join(root, `${ASIDE}.1-kept`, "chat/a.lua"), "utf8")).toBe("ha");
        expect(next.output).toContain("/data/.opscrew-fivem-resources.1-kept");
      });

      it("leaves the resources in place after a failed install, so the game starts as it is", () => {
        const root = cut();
        writeFileSync(file(root, "chat/b.lua"), "completed by hand");
        expect(start(root, { script: FIVEM_STEP, env, installStatus: 5 }).status).toBe(1);
        expect(aside(root)).toEqual([]);
        rmSync(join(root, "data", ".opscrew-installing"), { recursive: true });
        const next = start(root, { script: FIVEM_STEP, env });
        expect(next.calls.at(-1)).toBe("start [applied: ]");
        expect(read(root, "chat/b.lua")).toBe("completed by hand");
        expect(read(root, "own/mine.lua")).toBe("the owner's");
      });

      it("sets each half folder aside on its own, names them, then puts the owner's back", () => {
        const root = cut();
        writeFileSync(file(root, "chat/b.lua"), "the owner's edit");
        // The start step's install and the shared entrypoint's each leave half a folder.
        const failed = start(root, {
          script: FIVEM_STEP,
          env: { ...env, FAKE_HALF: "1" },
          installStatus: 5,
        });
        expect(failed.status).toBe(1);
        expect(aside(root)).toEqual([".opscrew-fivem-resources.1", ".opscrew-fivem-resources.2"]);
        expect(failed.output).toMatch(
          /to start it as it is\. First copy back .*\/data\/\.opscrew-fivem-resources\.2 .*\/data\/\.opscrew-fivem-resources\.1 /,
        );
        expect(start(root, { script: FIVEM_STEP, env }).status).toBe(0);
        whole(root);
        expect(readFileSync(join(root, `${ASIDE}.1-kept`, "chat/b.lua"), "utf8")).toBe(
          "the owner's edit",
        );
      });

      it("fetches them again when a version file was left from an earlier install", () => {
        const root = fivem();
        mkdirSync(join(root, "data", "data"));
        writeFileSync(join(root, VERSION), "1\n");
        mkdirSync(join(root, `${ASIDE}.1-kept`));
        writeFileSync(join(root, `${ASIDE}.1-kept`, "old.lua"), "old");
        start(root, { script: FIVEM_STEP, env: { ...env, FAKE_INSTALL_CUT: "1", FAKE_HALF: "1" } });
        expect(existsSync(join(root, VERSION))).toBe(false);
        expect(start(root, { script: FIVEM_STEP, env }).status).toBe(0);
        expect(read(root, "chat/b.lua")).toBe("whole\n");
        expect(existsSync(file(root, "old.lua"))).toBe(false);
        expect(aside(root)).toEqual([
          ".opscrew-fivem-resources.1-kept",
          ".opscrew-fivem-resources.2-kept",
        ]);
      });

      it("copies nothing back after a first install", () => {
        const root = fivem();
        mkdirSync(join(root, `${ASIDE}.1`));
        writeFileSync(join(root, `${ASIDE}.1`, "old.lua"), "old");
        expect(start(root, { script: FIVEM_STEP, env }).status).toBe(0);
        expect(existsSync(file(root, "old.lua"))).toBe(false);
        expect(aside(root)).toEqual([".opscrew-fivem-resources.1"]);
      });

      it("leaves the folder alone once LinuxGSM wrote the version file", () => {
        const root = cut();
        mkdirSync(join(root, "data", "data"));
        writeFileSync(join(root, VERSION), "1\n");
        expect(start(root, { script: FIVEM_STEP, env }).status).toBe(0);
        expect(existsSync(file(root, "chat/b.lua"))).toBe(false);
        expect(aside(root)).toEqual([]);
      });

      it("says no exit status when the folder can't be set aside", () => {
        const root = cut();
        writeFileSync(join(root, "bin", "mv"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
        const failed = start(root, { env });
        expect(failed).toMatchObject({ status: 1, calls: [] });
        expect(failed.output).toContain("the install couldn't start, so the game didn't start");
        expect(failed.output).not.toContain("exit status");
      });

      it("does it the same way in the start step and the shared entrypoint", () => {
        const functions = (script: string) =>
          /^resources_aside_all\(\) \{\n[\s\S]*?^resources_after_failure\(\) \{\n[\s\S]*?^\}\n/m.exec(
            readFileSync(script, "utf8"),
          )?.[0];
        expect(functions(SCRIPT)).toContain("put_resources_back() {");
        expect(functions(FIVEM_STEP)).toBe(functions(SCRIPT));
      });
    });
  });
});

describe("RCON for console commands", { timeout: 120_000 }, () => {
  const MINECRAFT = "serverfiles/server.properties";
  const ZOMBOID = "Zomboid/Server/pzserver.ini";
  const one = "a".repeat(32);
  const other = "b".repeat(32);
  /** Starts `game` whose settings are `before`, and gives them as the game finds them. */
  const settings = (game: string, file: string, before: string | undefined, env = {}) => {
    const root = container();
    const path = join(root, "data", file);
    if (before !== undefined) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, before);
    }
    // The jar the entrypoint checks before Minecraft starts.
    for (const jar of ["minecraft_server.jar", "paper.jar"]) {
      writeFileSync(join(root, "data", "serverfiles", jar), "whole");
    }
    const begin = (extra: Record<string, string> = env) => {
      const { status, output, calls } = start(root, { env: { GAMESERVER: game, ...extra } });
      expect(status).toBe(0);
      expect(calls.at(-1)).toMatch(/^start /);
      expect(output).not.toContain(one);
      return {
        output,
        text: existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8") : undefined,
        files: existsSync(dirname(path)) ? readdirSync(dirname(path)) : [],
      };
    };
    return { root, path, begin };
  };

  it.each(["mcserver", "pmcserver"])(
    "turns it on in %s's settings, and changes nothing else",
    (game) => {
      const before =
        "#Minecraft server properties\nenable-rcon=false\nmotd=caf\u00e9 enable-rcon=no\nrcon.password=theirs\nrcon.port=1\nserver-port=25565\n";
      const { begin } = settings(game, MINECRAFT, before, { RCON_PASSWORD: one });
      const { text, files } = begin();
      expect(text).toBe(
        `#Minecraft server properties\nmotd=caf\u00e9 enable-rcon=no\nserver-port=25565\nenable-rcon=true\nrcon.port=25575\nrcon.password=${one}\n`,
      );
      expect(files.filter((name) => name.startsWith("server.properties"))).toEqual([
        "server.properties",
      ]);
      // The next start gives a new password in the old one's place.
      expect(begin({ RCON_PASSWORD: other }).text).toBe(text?.replace(one, other));
    },
  );

  it("sets Project Zomboid's port and password", () => {
    const before = "PVP=true\nRCONPort=27015\nRCONPassword=made-by-linuxgsm\nPublic=false\n";
    const { begin } = settings("pzserver", ZOMBOID, before, { RCON_PASSWORD: one });
    expect(begin().text).toBe(`PVP=true\nPublic=false\nRCONPort=27015\nRCONPassword=${one}\n`);
  });

  it("sets Counter-Strike 2's password in its config, in the config's own form", () => {
    const file = "serverfiles/game/csgo/cfg/cs2server.cfg";
    const before =
      'hostname "ours"\nrcon_password "theirs"\n// rcon_password is set below\nrcon_password theirs\nsv_password ""\n';
    const { begin } = settings("cs2server", file, before, { RCON_PASSWORD: one });
    expect(begin().text).toBe(
      `hostname "ours"\n// rcon_password is set below\nsv_password ""\nrcon_password "${one}"\n`,
    );
  });

  const FIVEM = "serverfiles/server.cfg";
  const FIVEM_MARK =
    "# OpsCrew: the next line turns the remote console on. OpsCrew writes both at each start.\n";

  it("sets FiveM's password in its config, and leaves the license key's line", () => {
    const before = 'sv_licenseKey "from-vault"\n#rcon_password ""\nrcon_password "theirs"\n';
    const { begin } = settings("fivemserver", FIVEM, before, { RCON_PASSWORD: one });
    const { text } = begin();
    expect(text).toBe(
      `sv_licenseKey "from-vault"\n#rcon_password ""\n${FIVEM_MARK}rcon_password "${one}"\n`,
    );
    // The next start has both lines once, with the new password.
    expect(begin({ RCON_PASSWORD: other }).text).toBe(text?.replace(one, other));
  });

  it("turns FiveM's console off again without the variable, and touches no line of the owner's", () => {
    const before = '# mine\nsv_hostname "caf\u00e9"\n';
    const { path, begin } = settings("fivemserver", FIVEM, before, { RCON_PASSWORD: one });
    const on = begin().text ?? "";
    const { output, text, files } = begin({});
    expect(text).toBe(before);
    expect(output).toContain("turned FiveM's remote console off");
    expect(files.filter((name) => name.startsWith("server.cfg"))).toEqual(["server.cfg"]);

    // The mark and its line may have been indented, and an empty password is none.
    const indented = `  ${FIVEM_MARK}\trcon_password "${one}"\nrcon_password ""\n`;
    writeFileSync(path, indented);
    const without = begin({});
    expect(without.text).toBe('rcon_password ""\n');
    expect(without.output).toContain("turned FiveM's remote console off");

    // Lines the owner added later stay, also a password of their own and one after the mark alone, and
    // so does OpsCrew's own line once someone edited it. The log says what they do.
    for (const [text, left] of [
      [`${on}rcon_password "theirs"\n`, `${before}rcon_password "theirs"\n`],
      [`${on}set rcon_password theirs\n`, `${before}set rcon_password theirs\n`],
      [
        `${FIVEM_MARK}ensure chat\nrcon_password "theirs"\n`,
        'ensure chat\nrcon_password "theirs"\n',
      ],
      [`${FIVEM_MARK}rcon_password "theirs" # note\n`, 'rcon_password "theirs" # note\n'],
    ] as const) {
      writeFileSync(path, text);
      const kept = begin({});
      expect(kept.text).toBe(left);
      expect(kept.output).toContain(
        "another line there still sets rcon_password, so the console stays open to the internet",
      );
      expect(kept.output).not.toMatch(/turned FiveM's remote console off|theirs/);
    }

    const theirs = '# rcon\nrcon_password "theirs"\n';
    const own = settings("fivemserver", FIVEM, theirs).begin();
    expect(own.text).toBe(theirs);
    expect(own.output).not.toContain("remote console");
  });

  it.each([
    ["cs2server", "serverfiles/game/csgo/cfg/cs2server.cfg"],
    ["fivemserver", FIVEM],
  ])("makes no settings for %s, whose default ones LinuxGSM then writes", (game, file) => {
    const { path, begin } = settings(game, file, undefined, { RCON_PASSWORD: one });
    rmSync(path, { force: true });
    const { output, text } = begin();
    expect(text).toBeUndefined();
    expect(output).toContain(`there is no /data/${file} yet, so RCON is off`);
    // LinuxGSM wrote it as it started the game.
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "// the default\n");
    expect(begin().text).toContain(`rcon_password "${one}"\n`);
  });

  it("turns FiveM's console on at the very first start, after LinuxGSM's install", () => {
    const root = container({ installed: false });
    const { status, calls } = start(root, {
      env: { GAMESERVER: "fivemserver", RCON_PASSWORD: one },
    });
    expect(status).toBe(0);
    expect(calls[0]).toMatch(/^auto-install /);
    expect(readFileSync(join(root, "data", FIVEM), "utf8")).toBe(
      `# installed by LinuxGSM\n${FIVEM_MARK}rcon_password "${one}"\n`,
    );
  });

  it("turns 7 Days to Die's Telnet on in its config, and changes nothing else", () => {
    const before = [
      '<?xml version="1.0"?>',
      "<ServerSettings>",
      '\t<property name="ServerName" value="Caf\u00e9 & co"/>',
      '\t<property name="TelnetEnabled"\t\tvalue="false"/>\t<!-- Turns it on -->',
      '\t<property name="TelnetPort" value="1"/>',
      '\t<property name="TelnetPassword" value="theirs"/><property name="TelnetFailedLoginLimit" value="10"/>',
      "</ServerSettings>",
      "",
    ].join("\n");
    const file = "serverfiles/sdtdserver.xml";
    const { begin } = settings("sdtdserver", file, before, { RCON_PASSWORD: one });
    const { text, files } = begin();
    expect(text).toBe(
      [
        '<?xml version="1.0"?>',
        "<ServerSettings>",
        '\t<property name="ServerName" value="Caf\u00e9 & co"/>',
        "\t\t<!-- Turns it on -->",
        '\t<property name="TelnetFailedLoginLimit" value="10"/>',
        '  <property name="TelnetEnabled" value="true"/>',
        '  <property name="TelnetPort" value="8081"/>',
        `  <property name="TelnetPassword" value="${one}"/>`,
        "</ServerSettings>",
        "",
      ].join("\n"),
    );
    expect(files.filter((name) => name.startsWith("sdtdserver"))).toEqual(["sdtdserver.xml"]);
    // The next start puts a new password in the old one's place.
    expect(begin({ RCON_PASSWORD: other }).text).toBe(text?.replace(one, other));
  });

  const TELNET = [
    '  <property name="TelnetEnabled" value="true"/>',
    '  <property name="TelnetPort" value="8081"/>',
    `  <property name="TelnetPassword" value="${one}"/>`,
    "",
  ].join("\n");
  const NAME = '<property name="ServerName" value="Ours"/>';

  it.each<[string, string, string]>([
    [
      "a closing tag of its own",
      `<ServerSettings>\n<property name="TelnetPort" value="1"></property>\n${NAME}\n</ServerSettings>\n`,
      `<ServerSettings>\n${NAME}\n${TELNET}</ServerSettings>\n`,
    ],
    [
      "single quotes, and spaces around `=`",
      `<ServerSettings>\n<property name = 'TelnetPassword' value\t=\t'theirs' />\n${NAME}\n</ServerSettings>\n`,
      `<ServerSettings>\n${NAME}\n${TELNET}</ServerSettings>\n`,
    ],
    [
      "`>` and quotes in a value",
      `<ServerSettings>\n<property value='a > "b"' name="TelnetPassword"/>\n<property name="ServerName" value="a > b's"/>\n</ServerSettings>\n`,
      `<ServerSettings>\n<property name="ServerName" value="a > b's"/>\n${TELNET}</ServerSettings>\n`,
    ],
    [
      "tags over several lines",
      `<ServerSettings>\n  <property\n    name="TelnetEnabled"\n    value="false"\n  >\n  </property>\n<property\n  name="ServerName" value="Ours"/>\n</ServerSettings>\n`,
      `<ServerSettings>\n<property\n  name="ServerName" value="Ours"/>\n${TELNET}</ServerSettings>\n`,
    ],
    [
      "Windows' line ends",
      `<ServerSettings>\r\n\t<property name="TelnetPort" value="1"/>\r\n\t${NAME}\r\n</ServerSettings>\r\n`,
      `<ServerSettings>\r\n\t${NAME}\r\n${TELNET}</ServerSettings>\r\n`,
    ],
    [
      "one line",
      `<?xml version="1.0"?><ServerSettings>${NAME}<property name="TelnetPort" value="1"/><property name="TelnetPassword" value="theirs"></property></ServerSettings>\n`,
      `<?xml version="1.0"?><ServerSettings>${NAME}${TELNET}</ServerSettings>\n`,
    ],
    [
      "comments, which stay",
      `<ServerSettings>\n<!-- <property name="TelnetPort" value="1"/> </ServerSettings> -->\n${NAME}\n</ServerSettings>\n`,
      `<ServerSettings>\n<!-- <property name="TelnetPort" value="1"/> </ServerSettings> -->\n${NAME}\n${TELNET}</ServerSettings>\n`,
    ],
  ])("reads 7 Days to Die's config with %s", (_what, before, after) => {
    const { begin } = settings("sdtdserver", "serverfiles/sdtdserver.xml", before, {
      RCON_PASSWORD: one,
    });
    expect(begin().text).toBe(after);
    // The next starts keep it, but for the password.
    begin();
    const { text } = begin();
    expect(text?.split('name="Telnet')).toHaveLength(after.split('name="Telnet').length);
    expect(begin({ RCON_PASSWORD: other }).text).toBe(text?.replace(one, other));
  });

  it.each([
    undefined,
    "<ServerSettings>\n",
    "<ServerSettings>\n<!-- </ServerSettings>\n",
    // A Telnet setting that would be left over beside OpsCrew's.
    '<ServerSettings>\n<Property name="TelnetPort" value="1"/>\n</ServerSettings>\n',
    '<ServerSettings>\n<property name="TelnetPort">1</property>\n</ServerSettings>\n',
    "<ServerSettings>\n<property name=TelnetPort value=1/>\n</ServerSettings>\n",
  ])("leaves 7 Days to Die's config as it is when it can't take the lines (%j)", (before) => {
    const { begin } = settings("sdtdserver", "serverfiles/sdtdserver.xml", before, {
      RCON_PASSWORD: one,
    });
    const { output, text } = begin();
    expect(output).toContain("couldn't turn RCON on in /data/serverfiles/sdtdserver.xml");
    expect(text).toBe(before);
  });

  it("writes the settings of a game that has none yet", () => {
    const { begin } = settings("mcserver", MINECRAFT, undefined, { RCON_PASSWORD: one });
    expect(begin().text).toBe(`enable-rcon=true\nrcon.port=25575\nrcon.password=${one}\n`);
  });

  it("leaves the settings as they are without the variable, and another game's with it", () => {
    const before = "enable-rcon=false\nrcon.password=theirs\n";
    expect(settings("mcserver", MINECRAFT, before).begin().text).toBe(before);
    expect(settings("vhserver", MINECRAFT, before, { RCON_PASSWORD: one }).begin().text).toBe(
      before,
    );
  });

  it("starts the game when it can't write them, and says that commands won't arrive", () => {
    const { root, path, begin } = settings("mcserver", MINECRAFT, undefined, {
      RCON_PASSWORD: one,
    });
    mkdirSync(path);
    const { output } = begin();
    expect(output).toContain(
      "couldn't turn RCON on in /data/serverfiles/server.properties, so console commands don't reach the game",
    );
    expect(readdirSync(join(root, "data", "serverfiles"))).toContain("server.properties");
  });

  it("does none of it for one LinuxGSM command", () => {
    const before = "enable-rcon=false\n";
    const { root, path } = settings("mcserver", MINECRAFT, before);
    start(root, { args: ["details"], env: { GAMESERVER: "mcserver", RCON_PASSWORD: one } });
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("hands the variable to neither LinuxGSM nor the mod install script", () => {
    const { root, begin } = settings("mcserver", MINECRAFT, "enable-rcon=false\n", {
      RCON_PASSWORD: one,
    });
    const spy = 'printf \'%s\\n\' "$RCON_PASSWORD$RCON_LINES" >> "$OPSCREW_GAME_ROOT/seen.log"\n';
    for (const [folder, name] of [
      ["app", "entrypoint.sh"],
      ["opt/gamesrv", "mods.sh"],
    ] as const) {
      const script = join(root, folder, name);
      writeFileSync(script, readFileSync(script, "utf8").replace("\n", `\n${spy}`));
    }
    begin();
    expect(readFileSync(join(root, "seen.log"), "utf8")).toBe("\n\n");
  });
});

describe("the game templates' build file", { timeout: 120_000 }, () => {
  /** Writes `files` under the container's folder `base`, the game's data by default. */
  function put(root: string, files: Record<string, string>, base = "data"): void {
    for (const [name, text] of Object.entries(files)) {
      const path = join(root, base, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
  }
  const written = (root: string) => {
    const path = join(root, "data", "opscrew-build.txt");
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  };
  const env = (server: string) => ({ GAMESERVER: server, LGSM_CONFIG: "/data/config-lgsm" });
  /** A Steam game's config and manifest, as LinuxGSM and SteamCMD write them. */
  const steam = (server: string, appid: string, build: string) => ({
    [`config-lgsm/${server}/_default.cfg`]: `## App ID\nappid="${appid}"\nbranch=""\n`,
    [`serverfiles/steamapps/appmanifest_${appid}.acf`]: `"AppState"\n{\n\t"appid"\t\t"${appid}"\n\t"buildid"\t\t"${build}"\n\t"TargetBuildID"\t\t"9"\n}\n`,
  });
  const jar = (id: string) => ({
    "serverfiles/minecraft_server.jar": JSON.stringify({ id, name: `Release ${id}` }, null, 2),
  });

  it("holds the installed build of each kind of game, written as the game's user", () => {
    const cases: [string, Record<string, string>, string][] = [
      ["mcserver", jar("1.21.8"), "1.21.8"],
      ["pmcserver", { "serverfiles/build.txt": "1.21.8-133\n" }, "1.21.8-133"],
      ["fivemserver", { "data/fivemserver-fivem-version": "17000\r\n" }, "17000"],
      [
        "vhserver",
        {
          ...steam("vhserver", "896660", "20661528"),
          // Another Steam app's manifest beside the game's own
          "serverfiles/steamapps/appmanifest_1007.acf": '"buildid"\t\t"333"\n',
        },
        "20661528",
      ],
    ];
    for (const [server, files, build] of cases) {
      const root = container();
      put(root, files);
      const started = start(root, { env: env(server) });
      expect(started, server).toMatchObject({ status: 0, output: "" });
      expect(written(root), server).toBe(`${build}\n`);
      expect(lines(root, "loop.log")[0], server).toBe("gosu linuxgsm sh");
      expect(filesUnder(join(root, "data")), server).not.toContain("opscrew-build.txt.new");
    }
  });

  it("holds the new build before the update's id is recorded, and the old one after a failed update", () => {
    const root = container({ request: "req-1\n" });
    put(root, steam("vhserver", "896660", "100"));
    put(root, steam("vhserver", "896660", "101"), "next");
    // A command of its own, so only the update's own write is seen
    start(root, { env: env("vhserver"), args: ["details"] });
    expect(written(root)).toBe("101\n");
    expect(lines(root, "calls.log")).toEqual(["update [applied: ]", "details [applied: req-1]"]);

    const failed = container({ request: "req-1\n" });
    put(failed, steam("vhserver", "896660", "100"));
    start(failed, { env: env("vhserver"), updateStatus: 7 });
    expect(written(failed)).toBe("100\n");
  });

  it("is there after a first start's install, and neither read nor written for a command", () => {
    const root = container({ installed: false });
    put(root, { "config-lgsm/vhserver/_default.cfg": 'appid="896660"\n' });
    start(root, { env: env("vhserver") });
    expect(written(root)).toBeUndefined();
    put(root, steam("vhserver", "896660", "100"));
    start(root, { env: env("vhserver"), args: ["details"] });
    expect(written(root)).toBeUndefined();
    start(root, { env: env("vhserver") });
    expect(written(root)).toBe("100\n");
  });

  it("is removed, and the game still starts, when the build isn't known or isn't a plain version", () => {
    const pmc = (text: string) => ({ "serverfiles/build.txt": text });
    const cases: [string, Record<string, string>][] = [
      ["mcbserver", {}],
      ["mcserver", {}],
      ["mcserver", { "serverfiles/minecraft_server.jar": "not a jar" }],
      ["mcserver", jar("")],
      ["mcserver", jar("1.21 $(touch pwned)")],
      ["vhserver", {}],
      ["vhserver", { "config-lgsm/vhserver/_default.cfg": 'appid="896660"\n' }],
      ["pmcserver", pmc("")],
      ["pmcserver", pmc("\n1.21.8\n")],
      ["pmcserver", pmc("-1\n")],
      ["pmcserver", pmc("1.21 8\n")],
      ["pmcserver", pmc("1.21\u20288\n")],
      ["pmcserver", pmc(`${"1".repeat(65)}\n`)],
      ["pmcserver", pmc("1".repeat(5_000))],
    ];
    for (const [server, files] of cases) {
      const root = container();
      put(root, { ...files, "opscrew-build.txt": "old\n" });
      const what = `${server} ${JSON.stringify(files).slice(0, 80)}`;
      expect(start(root, { env: env(server) }), what).toMatchObject({
        status: 0,
        calls: [MODS, "start [applied: ]"],
        output: "",
      });
      expect(written(root), what).toBeUndefined();
    }
  });

  it("says so, starts the game, and keeps no old build when the file can't be written", () => {
    const root = container();
    put(root, { "serverfiles/build.txt": "1.21.8-133\n", "opscrew-build.txt": "1.21.8-132\n" });
    // A folder where the temporary file goes
    mkdirSync(join(root, "data", "opscrew-build.txt.new"));
    const started = start(root, { env: env("pmcserver") });
    expect(started).toMatchObject({ status: 0, calls: [MODS, "start [applied: ]"] });
    expect(started.output).toContain("OpsCrew: couldn't write the game's installed build");
    expect(written(root)).toBeUndefined();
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

    // The build was written and the mod install script ran, and both ended, before the loop started. The loop waits 30 seconds
    // before each round, the first too, so no process of the game's user runs while LinuxGSM's
    // entrypoint changes that user. Each round runs as the game's user, only lists the sessions,
    // and writes only that file.
    const loop = lines(root, "loop.log");
    expect(loop.slice(0, 3)).toEqual(["gosu linuxgsm sh", "gosu linuxgsm mods.sh", "sleep 30"]);
    expect(new Set(loop.slice(2))).toEqual(new Set(["sleep 30", "gosu linuxgsm sh"]));
    expect(new Set(lines(root, "tmux.log"))).toEqual(
      new Set(["-L vhserver-1a2b3c4d list-sessions -F #{session_name}"]),
    );
    expect(filesUnder(join(root, "data"))).toEqual([
      ".opscrew-alive",
      "data/vhserver.uid",
      "serverfiles/server.cfg",
    ]);

    // It never stopped the game, holds none of the container's output and ends with the game.
    expect(existsSync(join(root, "stop"))).toBe(false);
    game.stop();
    expect(await game.stopped).toEqual({ status: 0, output: "" });
    expect(lines(root, "calls.log")).toEqual([MODS, "start [applied: ]"]);
    await loopEnded(root);
  });
});

describe("a start that never became a game", { timeout: 120_000 }, () => {
  const ENDED =
    "OpsCrew: the game isn't running about a minute after LinuxGSM's start (its output above may say why), so this container ends and starts again\n";
  const TOO_LONG =
    "OpsCrew: the game didn't start within 10 minutes, so this container ends and starts again\n";

  /** Bash may add a line of its own after it: which process got the hang-up. */
  const startingWith = (line: string) =>
    expect.stringMatching(new RegExp(`^${line.replace(/[.()]/g, "\\$&")}`));

  /** LinuxGSM's session for the game runs. */
  function openSession(root: string): void {
    mkdirSync(join(root, "data", "data"));
    writeFileSync(join(root, "data", "data", "vhserver.uid"), "1a2b3c4d\n");
    mkdirSync(join(root, "tmux"));
    writeFileSync(join(root, "tmux", "vhserver-1a2b3c4d"), "vhserver\n");
  }

  /** LinuxGSM's files of its own in the container, one of them cut off, and the owner's config. */
  function downloads(root: string): void {
    const defaults = join(root, "app", "lgsm", "config-default", "config-lgsm", "vhserver");
    for (const folder of [
      defaults,
      join(root, "app", "lgsm", "tmp"),
      join(root, "app", "lgsm", "modules"),
    ]) {
      mkdirSync(folder, { recursive: true });
    }
    writeFileSync(join(defaults, "_default.cfg"), "## cut o");
    writeFileSync(join(root, "app", "lgsm", "tmp", "linuxgsm.sh"), "#!/bin/ba");
    writeFileSync(join(root, "app", "lgsm", "modules", "core_dl.sh"), "#!/bin/bash\n");
  }

  it("ends the container about a minute after LinuxGSM's start ended without the game", async () => {
    const root = container();
    writeFileSync(join(root, "tail"), "");
    const ended = await run(root).stopped;

    expect(ended).toEqual({ status: 129, output: startingWith(ENDED) });
    // The loop waits once more before it sees that the container ended.
    await loopEnded(root);
    expect(waits(root)).toBe(2 + 1);
    expect(readFileSync(join(root, "var", "opscrew-start-failed"), "utf8")).toMatch(/^\d+\n$/);
  });

  it("gives a start that is still busy 10 minutes", async () => {
    const root = container();
    const ended = await run(root).stopped;

    expect(ended).toEqual({ status: 129, output: startingWith(TOO_LONG) });
    // The loop waits once more before it sees that the container ended.
    await loopEnded(root);
    expect(waits(root)).toBe(20 + 1);
  });

  it("leaves a game that ran and was stopped alone", async () => {
    const root = container();
    openSession(root);
    const game = run(root);
    await nextRounds(root);
    rmSync(join(root, "tmux", "vhserver-1a2b3c4d"));
    writeFileSync(join(root, "tail"), "");
    const target = waits(root) + 25;
    while (waits(root) < target) await pause(50);

    game.stop();
    expect(await game.stopped).toEqual({ status: 0, output: "" });
    expect(existsSync(join(root, "var", "opscrew-start-failed"))).toBe(false);
  });

  /** Lets the loop go round `count` times more. */
  async function rounds(root: string, count: number): Promise<void> {
    const target = waits(root) + count;
    while (waits(root) < target) await pause(50);
  }

  /** The game's container still runs, and ends as usual once the game stops. */
  async function expectLeftAlone(root: string, game: ReturnType<typeof run>): Promise<void> {
    expect(existsSync(join(root, "var", "opscrew-start-failed"))).toBe(false);
    game.stop();
    expect(await game.stopped).toEqual({ status: 0, output: "" });
  }

  it("leaves a game alone whose session has another name", async () => {
    const root = container();
    writeFileSync(join(root, "names"), "bash\ntmux: server\n");
    writeFileSync(join(root, "tail"), "");
    const game = run(root);
    await rounds(root, 25);
    // Only the game's own session keeps the liveness file fresh.
    expect(existsSync(join(root, "data", ".opscrew-alive"))).toBe(false);
    await expectLeftAlone(root, game);
  });

  it("doesn't count while LinuxGSM's entrypoint still prepares the container", async () => {
    const root = container();
    writeFileSync(join(root, "preparing"), "");
    const game = run(root);
    await rounds(root, 25);
    await expectLeftAlone(root, game);
  });

  it.each([
    ["processes", "/bin/bash ./vhserver update\n"],
    ["processes", "/bin/bash /app/vhserver ai\n"],
    ["names", "bash\nsteamcmd\n"],
  ])(
    "doesn't end a start while LinuxGSM installs or updates the game (%s: %j)",
    async (file, text) => {
      const root = container();
      writeFileSync(join(root, file), text);
      const game = run(root);
      await rounds(root, 25);
      await expectLeftAlone(root, game);
    },
  );

  it("doesn't end a repair by hand after a failed start, and counts again from its end", async () => {
    const root = container();
    writeFileSync(join(root, "tail"), "");
    writeFileSync(join(root, "processes"), "/bin/bash ./vhserver validate\n");
    const game = run(root);
    await rounds(root, 6);
    expect(existsSync(join(root, "var", "opscrew-start-failed"))).toBe(false);

    rmSync(join(root, "processes"));
    expect(await game.stopped).toEqual({ status: 129, output: startingWith(ENDED) });
  });

  it("counts for a command of LinuxGSM's that installs nothing", async () => {
    const root = container();
    writeFileSync(join(root, "tail"), "");
    writeFileSync(
      join(root, "processes"),
      "/bin/bash ./vhserver update-lgsm\n./vhserver details\n",
    );
    expect(await run(root).stopped).toEqual({ status: 129, output: startingWith(ENDED) });
  });

  describe("a game LinuxGSM started and stopped before the loop looked", () => {
    /** LinuxGSM's marks: the start's time, and its monitor's mark while the game should run. */
    function marks(root: string, started: number, monitored: boolean): void {
      const locks = join(root, "app", "lgsm", "lock");
      mkdirSync(locks, { recursive: true });
      writeFileSync(join(locks, "vhserver-last-started.lock"), `${started}\n`);
      if (monitored) writeFileSync(join(locks, "vhserver-monitoring.lock"), `${started}\n`);
      writeFileSync(join(root, "tail"), "");
    }
    const now = () => Math.floor(Date.now() / 1000);

    it("is left alone when it was stopped on purpose", async () => {
      const root = container();
      marks(root, now() + 60, false);
      const game = run(root);
      await rounds(root, 25);
      await expectLeftAlone(root, game);
    });

    it.each([
      ["it crashed", 60, true],
      ["the marks are from an earlier start", -3600, false],
    ])("is started again when %s", async (_name, after, monitored) => {
      const root = container();
      marks(root, now() + after, monitored);
      expect(await run(root).stopped).toEqual({ status: 129, output: startingWith(ENDED) });
    });
  });

  it("waits out the minute since a failed try, and lets LinuxGSM download its files again", () => {
    const root = container({ installed: false });
    const failed = start(root, { installStatus: 1 });
    expect(failed.status).toBe(1);
    downloads(root);
    writeFileSync(join(root, "loop.log"), "");

    const next = start(root);
    expect(next.status).toBe(0);
    const left = Number(/trying again in (\d+) seconds/.exec(next.output)?.[1]);
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(60);
    // LinuxGSM's files, the wait, the installed build, then the mods.
    expect(lines(root, "loop.log").slice(0, 4)).toEqual([
      "gosu linuxgsm sh",
      `sleep ${left}`,
      "gosu linuxgsm sh",
      "gosu linuxgsm mods.sh",
    ]);
    expect(filesUnder(join(root, "app"))).toEqual(["entrypoint.sh", "lgsm/modules/core_dl.sh"]);
    expect(filesUnder(join(root, "var"))).toEqual([]);
  });

  it("doesn't wait when the failed try began more than a minute ago", () => {
    const root = container();
    writeFileSync(join(root, "var", "opscrew-start-failed"), "1700000000\n");
    downloads(root);

    const next = start(root);
    expect(next.status).toBe(0);
    expect(next.output).toBe("");
    expect(filesUnder(join(root, "app"))).toEqual(["entrypoint.sh", "lgsm/modules/core_dl.sh"]);
  });

  it("keeps LinuxGSM's files after a start that didn't fail", () => {
    const root = container();
    downloads(root);

    expect(start(root).status).toBe(0);
    expect(filesUnder(join(root, "app"))).toHaveLength(4);
  });
});
