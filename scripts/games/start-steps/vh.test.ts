import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/** Valheim's start step, which the generator puts in the Valheim template before the shared one. */
const SCRIPT = fileURLToPath(new URL("./vh.sh", import.meta.url));
const SH =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
    ? "C:\\Program Files\\Git\\bin\\sh.exe"
    : "sh";

/** BepInEx's five variables, as the game process should get them. */
const NAMES = [
  "DOORSTOP_ENABLED",
  "DOORSTOP_TARGET_ASSEMBLY",
  "LD_LIBRARY_PATH",
  "LD_PRELOAD",
  "SteamAppId",
] as const;

/**
 * A script's lines that log, to `<log>`, each of BepInEx's variables (`NAME=value`, or
 * `NAME unset`) and LinuxGSM's `preexecutable`.
 */
function logVariables(log: string): string[] {
  return [...NAMES, "preexecutable"].map(
    (name) =>
      `if [ -n "\${${name}+set}" ]; then printf '%s=%s\\n' ${name} "$${name}" >> "$OPSCREW_GAME_ROOT/${log}"; else printf '%s unset\\n' ${name} >> "$OPSCREW_GAME_ROOT/${log}"; fi`,
  );
}

/**
 * Stands in for the shared entrypoint the step hands over to, `opscrew-game-entrypoint.sh`: logs its
 * call and the variables it got, runs the mod install script's stand-in (which, with
 * FAKE_MODS_UNPACK set, puts the pack in place at this start, after the step ran, as the real one
 * unpacks a newly pinned pack), then hands over to LinuxGSM's entrypoint, as the real one does.
 */
const FAKE_SHARED = [
  "#!/bin/sh",
  'printf \'shared %s\\n\' "$*" >> "$OPSCREW_GAME_ROOT/calls.log"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR+set}`, in a script.
  'printf \'shared token %s\\n\' "${GAMESRV_AGENT_TOKEN+set}" >> "$OPSCREW_GAME_ROOT/token.log"',
  ...logVariables("shared.env"),
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR:-}`, in a script.
  'if [ "$#" -eq 0 ] && [ -n "${FAKE_MODS_UNPACK:-}" ]; then',
  '  mkdir -p "$OPSCREW_GAME_ROOT/data/serverfiles/BepInEx/core"',
  '  : > "$OPSCREW_GAME_ROOT/data/serverfiles/BepInEx/core/BepInEx.Preloader.dll"',
  "fi",
  'exec /bin/bash "$OPSCREW_GAME_ROOT/app/entrypoint.sh" "$@"',
  "",
].join("\n");

/** The project's password for players. */
const PASSWORD = "fixture-join-password";

/** The Node binary that runs the stand-in game. */
const NODE = process.execPath.replaceAll("\\", "/");

/**
 * Stands in for LinuxGSM's entrypoint and `vhserver start` (v26.6.0): logs the variables LinuxGSM
 * itself got; given a command, only logs it; else exports `LD_LIBRARY_PATH=./linux64:…` as
 * fix_vh.sh does, changes to the game's folder (command_start.sh's `cd "${executabledir}"`) and
 * runs the line command_start.sh gives tmux, `"${preexecutable} ${executable} ${startparameters}"`,
 * through the shell, as tmux runs it. Its `executable` runs the stand-in game with Node.
 */
const FAKE_LINUXGSM = [
  "#!/bin/bash",
  ...logVariables("linuxgsm.env"),
  'if [ "$#" -gt 0 ]; then printf \'linuxgsm %s\\n\' "$*" >> "$OPSCREW_GAME_ROOT/calls.log"; exit 0; fi',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR}`, in a script.
  "export LD_LIBRARY_PATH=./linux64:${LD_LIBRARY_PATH:-}",
  'cd "$OPSCREW_GAME_ROOT/data/serverfiles" || exit 1',
  `executable="'${NODE}' ./valheim_server.x86_64"`,
  // LinuxGSM's own, whose password is empty.
  "startparameters=\"-name 'My server' -password  -port 2456 -world Dedicated -crossplay\"",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR:-word}`, in a script.
  'startparameters="${FAKE_PARAMETERS:-$startparameters}"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR}`, in a script.
  'exec sh -c "${preexecutable:-} ${executable} ${startparameters}"',
  "",
].join("\n");

/**
 * Stands in for Valheim's server, `serverfiles/valheim_server.x86_64`: logs its arguments, the
 * folder it runs in and BepInEx's variables as it got them. It runs on Node, not on a shell: with
 * LD_PRELOAD naming a library that isn't there, Git for Windows' shell refuses to start, where
 * Linux's loader only warns.
 */
const FAKE_GAME = [
  'const { appendFileSync, writeFileSync } = require("node:fs");',
  'const root = process.env.OPSCREW_GAME_ROOT + "/";',
  'appendFileSync(root + "calls.log", "game " + process.argv.slice(2).join(" ") + "\\n");',
  'writeFileSync(root + "game.cwd", process.cwd().replaceAll("\\\\", "/") + "\\n");',
  `for (const name of ${JSON.stringify([...NAMES, "preexecutable", "VH_SERVER_PASSWORD"])}) {`,
  "  const value = process.env[name];",
  '  appendFileSync(root + "game.env", name + (value === undefined ? " unset" : "=" + value) + "\\n");',
  "}",
  "",
].join("\n");

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PACK = "data/serverfiles/BepInEx/core/BepInEx.Preloader.dll";

/** A container's root with Valheim installed, and with the BepInEx pack in place when `pack`. */
function container(pack: boolean): string {
  const root = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "vh-start-step-"));
  roots.push(root);
  for (const folder of ["app", "data/serverfiles", "usr/local/bin"]) {
    mkdirSync(join(root, folder), { recursive: true });
  }
  writeFileSync(join(root, "app", "entrypoint.sh"), FAKE_LINUXGSM);
  // As the Dockerfile copies them: the step and the shared entrypoint in /usr/local/bin.
  writeFileSync(join(root, "usr/local/bin/opscrew-game-start-step.sh"), readFileSync(SCRIPT), {
    mode: 0o755,
  });
  writeFileSync(join(root, "usr/local/bin/opscrew-game-entrypoint.sh"), FAKE_SHARED, {
    mode: 0o755,
  });
  writeFileSync(join(root, "data/serverfiles/valheim_server.x86_64"), FAKE_GAME, { mode: 0o755 });
  if (pack) {
    mkdirSync(join(root, "data/serverfiles/BepInEx/core"), { recursive: true });
    writeFileSync(join(root, PACK), "");
  }
  return root;
}

/** Starts the container: runs the step as the image's CMD names it. */
function start(
  root: string,
  options: { args?: string[]; modsUnpack?: boolean; password?: string; parameters?: string } = {},
) {
  const posixRoot = root.replaceAll("\\", "/");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    OPSCREW_GAME_ROOT: posixRoot,
    // As the image sets them: docker-linuxgsm's Dockerfile.
    USER: "linuxgsm",
    LGSM_SERVERFILES: "/data/serverfiles",
    GAMESERVER: "vhserver",
    GAMESRV_AGENT_TOKEN: "fixture-agent-token",
    VH_SERVER_PASSWORD: options.password ?? PASSWORD,
    // The Dockerfile's ENV, which the overlay's `launchThroughStep` adds.
    preexecutable: `${posixRoot}/usr/local/bin/opscrew-game-start-step.sh --launch-game`,
    ...(options.modsUnpack && { FAKE_MODS_UNPACK: "1" }),
    ...(options.parameters !== undefined && { FAKE_PARAMETERS: options.parameters }),
  };
  // The container's own environment has none of them.
  for (const name of NAMES) delete env[name];
  const result = spawnSync(
    SH,
    [`${posixRoot}/usr/local/bin/opscrew-game-start-step.sh`, ...(options.args ?? [])],
    { encoding: "utf8", env },
  );
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function lines(root: string, name: string): string[] {
  const path = join(root, name);
  return existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter((line) => line !== "")
    : [];
}

/** BepInEx's variables, as BepInExPack_Valheim's start_server_bepinex.sh sets them. */
const WITH_BEPINEX = [
  "DOORSTOP_ENABLED=1",
  "DOORSTOP_TARGET_ASSEMBLY=./BepInEx/core/BepInEx.Preloader.dll",
  // The pack's `./doorstop_libs:$LD_LIBRARY_PATH`, over fix_vh.sh's `./linux64:`.
  "LD_LIBRARY_PATH=./doorstop_libs:./linux64:",
  "LD_PRELOAD=libdoorstop_x64.so:",
  "SteamAppId=892970",
];
/** The game's variables without BepInEx: LinuxGSM's own LD_LIBRARY_PATH only. */
const WITHOUT_BEPINEX = [
  "DOORSTOP_ENABLED unset",
  "DOORSTOP_TARGET_ASSEMBLY unset",
  "LD_LIBRARY_PATH=./linux64:",
  "LD_PRELOAD unset",
  "SteamAppId unset",
];
/** What every process before the game gets: none of BepInEx's variables. */
const NONE = [
  "DOORSTOP_ENABLED unset",
  "DOORSTOP_TARGET_ASSEMBLY unset",
  "LD_LIBRARY_PATH unset",
  "LD_PRELOAD unset",
  "SteamAppId unset",
];

/**
 * The variables in `<log>`, without `preexecutable`. Git for Windows' shell hands a Windows
 * program such as Node LD_LIBRARY_PATH as a Windows path list (`a;b;.` for `./a:./b:`), which this
 * reads back in the shell's form.
 */
function variables(root: string, log: string): string[] {
  return lines(root, log)
    .filter((line) => !/^(preexecutable|VH_SERVER_PASSWORD)/.test(line))
    .map((line) =>
      process.platform === "win32" && line.startsWith("LD_LIBRARY_PATH=")
        ? `LD_LIBRARY_PATH=${line
            .slice("LD_LIBRARY_PATH=".length)
            .split(";")
            .map((part) => (part === "." ? "" : `./${part}`))
            .join(":")}`
        : line,
    );
}

// Each case starts a few shells, slow on Windows.
describe("Valheim's start step", { timeout: 60_000 }, () => {
  it("gives the game process BepInEx's five variables when the pack is there", () => {
    const root = container(true);
    const started = start(root);
    expect(started.status).toBe(0);
    expect(variables(root, "game.env")).toEqual(WITH_BEPINEX);
    // The game runs with LinuxGSM's own arguments, from its folder, so the pack's relative paths
    // resolve there.
    expect(lines(root, "calls.log")).toEqual([
      "shared ",
      `game -name My server -port 2456 -world Dedicated -crossplay -password ${PASSWORD}`,
    ]);
    expect(lines(root, "game.cwd")).toEqual([expect.stringMatching(/\/data\/serverfiles$/)]);
    expect(started.output).toContain("OpsCrew: BepInEx is in the server's folder");
  });

  it("gives them to the game process alone, never to LinuxGSM or the shared entrypoint", () => {
    const root = container(true);
    start(root);
    expect(variables(root, "shared.env")).toEqual(NONE);
    expect(variables(root, "linuxgsm.env")).toEqual(NONE);
    // LinuxGSM gets only its `preexecutable` setting, naming the step.
    expect(lines(root, "linuxgsm.env")).toContainEqual(
      expect.stringMatching(
        /^preexecutable=\S*\/usr\/local\/bin\/opscrew-game-start-step\.sh --launch-game$/,
      ),
    );
  });

  it("sets none of them without the pack", () => {
    const root = container(false);
    const started = start(root);
    expect(started.status).toBe(0);
    expect(variables(root, "game.env")).toEqual(WITHOUT_BEPINEX);
    expect(lines(root, "calls.log")).toContain(
      `game -name My server -port 2456 -world Dedicated -crossplay -password ${PASSWORD}`,
    );
    expect(started.output).not.toContain("BepInEx");
  });

  it("checks for the pack as the game starts, after the mod install script unpacked it", () => {
    const root = container(false);
    start(root, { modsUnpack: true });
    expect(variables(root, "game.env")).toEqual(WITH_BEPINEX);
  });

  it("sets none of them when the pack's folder is a link out of serverfiles", () => {
    const root = container(false);
    const outside = join(root, "outside");
    mkdirSync(join(outside, "core"), { recursive: true });
    writeFileSync(join(outside, "core", "BepInEx.Preloader.dll"), "");
    // A junction on Windows, which needs no rights; a folder link elsewhere.
    symlinkSync(outside, join(root, "data/serverfiles/BepInEx"), "junction");
    start(root);
    expect(variables(root, "game.env")).toEqual(WITHOUT_BEPINEX);
  });

  it("sets none of them when the pack's core folder is a link out of serverfiles", () => {
    const root = container(false);
    const outside = join(root, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "BepInEx.Preloader.dll"), "");
    mkdirSync(join(root, "data/serverfiles/BepInEx"));
    symlinkSync(outside, join(root, "data/serverfiles/BepInEx/core"), "junction");
    start(root);
    expect(variables(root, "game.env")).toEqual(WITHOUT_BEPINEX);
  });

  // A file link needs rights Windows doesn't give a test.
  it.skipIf(process.platform === "win32")(
    "sets none of them when BepInEx.Preloader.dll is a link in place of the file",
    () => {
      const root = container(false);
      writeFileSync(join(root, "outside.dll"), "");
      mkdirSync(join(root, "data/serverfiles/BepInEx/core"), { recursive: true });
      symlinkSync(join(root, "outside.dll"), join(root, PACK));
      start(root);
      expect(variables(root, "game.env")).toEqual(WITHOUT_BEPINEX);
    },
  );

  it("sets none of them when BepInEx.Preloader.dll is a folder", () => {
    const root = container(false);
    mkdirSync(join(root, PACK), { recursive: true });
    start(root);
    expect(variables(root, "game.env")).toEqual(WITHOUT_BEPINEX);
  });

  describe("the password players type", () => {
    const passwords = (root: string) =>
      lines(root, "calls.log")
        .filter((line) => line.startsWith("game "))
        .map((line) => line.split(" -password ").slice(1));

    it("reaches the game as its option, once, and never as a variable", () => {
      const root = container(false);
      const started = start(root);
      expect(passwords(root)).toEqual([[PASSWORD]]);
      expect(lines(root, "game.env")).toContain("VH_SERVER_PASSWORD unset");
      expect(started.output).not.toContain(PASSWORD);
    });

    it("is the owner's when LinuxGSM's config sets one", () => {
      const parameters = "-name x -password owners -port 2456 -world Dedicated";
      const config = "data/config-lgsm/vhserver/_default.cfg";
      const root = container(false);
      mkdirSync(join(root, "data/config-lgsm/vhserver"), { recursive: true });
      writeFileSync(join(root, config), 'serverpassword="" # Minimum password length is 5.\n');
      start(root, { parameters });
      writeFileSync(
        join(root, config),
        'serverpassword="owners" # Minimum password length is 5.\n',
      );
      start(root, { parameters });
      rmSync(join(root, config));
      start(root, { parameters });
      expect(passwords(root)).toEqual([["owners"], [PASSWORD], [PASSWORD]]);
    });

    it.each(["NOT SET", "not-used-0123"])(
      "is the project's when LinuxGSM's settings have none (%s)",
      (none) => {
        const root = container(false);
        mkdirSync(join(root, "data/config-lgsm/vhserver"), { recursive: true });
        writeFileSync(join(root, "data/config-lgsm/vhserver/_default.cfg"), 'serverpassword=""\n');
        start(root, { parameters: `-name x -password ${none} -port 2456 -world Dedicated` });
        expect(lines(root, "calls.log")).toContain(
          `game -name x -port 2456 -world Dedicated -password ${PASSWORD}`,
        );
      },
    );

    it("is random in LinuxGSM's own setting, unless the owner set one", () => {
      const root = container(false);
      const folder = join(root, "data/config-lgsm/vhserver");
      // What LinuxGSM's scripts read, in their order, as shell code, each time they run.
      const read = () => {
        const files = ["_default.cfg", "vhserver.cfg", "secrets-vhserver.cfg"];
        const script = files.map((name) => `if [ -f ./${name} ]; then . ./${name}; fi`);
        return spawnSync(SH, ["-c", [...script, 'printf %s "$serverpassword"'].join("\n")], {
          cwd: folder,
          encoding: "utf8",
          env: { ...process.env, configdirserver: "." },
        }).stdout;
      };
      const random = /^not-used-[0-9a-f]{32}$/;
      // Also when the start is refused.
      expect(start(root, { password: "" }).status).toBe(1);
      expect(read()).toMatch(random);
      writeFileSync(join(folder, "_default.cfg"), 'serverpassword=""\n');
      expect(read()).toMatch(random);
      writeFileSync(join(folder, "vhserver.cfg"), 'serverpassword="owners"\n');
      expect(read()).toBe("owners");
    });

    it("stops the start when LinuxGSM's config replaces the step", () => {
      const root = container(false);
      mkdirSync(join(root, "data/config-lgsm/vhserver"), { recursive: true });
      writeFileSync(join(root, "data/config-lgsm/vhserver/common.cfg"), 'preexecutable="nice"\n');
      const started = start(root);
      expect(started.status).toBe(1);
      expect(started.output).toContain(
        "Valheim doesn't start: /data/config-lgsm/vhserver/common.cfg sets preexecutable",
      );
      expect(lines(root, "calls.log")).toEqual([]);
    });

    it.each([
      ["none", "", "isn't set"],
      ["one of 4 characters", "abcd", "is shorter than 5 characters"],
      ["one with a space", "a password", "has a space"],
      ["one that begins with a dash", "-abcdef", "begins with '-'"],
    ])("stops the start with %s", (_name, password, reason) => {
      const root = container(false);
      const started = start(root, { password });
      expect(started.status).toBe(1);
      expect(started.output).toContain("its password (VH_SERVER_PASSWORD)");
      expect(started.output).toContain(reason);
      if (password !== "") expect(started.output).not.toContain(password);
      expect(lines(root, "calls.log")).toEqual([]);
    });

    it("stops the game's start when it is a part of the world's name", () => {
      const root = container(false);
      const started = start(root, { password: "Dedic" });
      expect(started.status).toBe(1);
      expect(started.output).toContain(
        "its password (VH_SERVER_PASSWORD) is a part of the world's name",
      );
      expect(passwords(root)).toEqual([]);
    });

    it("stops it as well when the owner's is, and says where that one is set", () => {
      const root = container(false);
      mkdirSync(join(root, "data/config-lgsm/vhserver"), { recursive: true });
      writeFileSync(join(root, "data/config-lgsm/vhserver/_default.cfg"), 'serverpassword=""\n');
      const started = start(root, { parameters: "-name x -password Dedic -world Dedicated" });
      expect(started.status).toBe(1);
      expect(started.output).toContain(
        "the password in LinuxGSM's config is a part of the world's name",
      );
      expect(started.output).not.toMatch(/VH_SERVER_PASSWORD|Dedic/);
      expect(passwords(root)).toEqual([]);
    });
  });

  it("hands a LinuxGSM command over as it is", () => {
    const root = container(true);
    expect(start(root, { args: ["update"] }).status).toBe(0);
    expect(lines(root, "calls.log")).toEqual(["shared update", "linuxgsm update"]);
    expect(variables(root, "linuxgsm.env")).toEqual(NONE);
  });

  it("keeps the game agent's token from everything it starts", () => {
    const root = container(true);
    start(root);
    expect(lines(root, "token.log")).toEqual(["shared token "]);
    expect(lines(root, "game.env").join("\n")).not.toContain("fixture-agent-token");
  });
});
