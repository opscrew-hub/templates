import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/** FiveM's start step, which the generator puts in the FiveM template before the shared one. */
const SCRIPT = fileURLToPath(new URL("./fivem.sh", import.meta.url));
const SH =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
    ? "C:\\Program Files\\Git\\bin\\sh.exe"
    : "sh";

/** A stand-in license key: plain words, so no secret scanner reads it as a real key. */
const KEY = "fixture-license-value-1";

/**
 * The parts of the server.cfg LinuxGSM installs for FiveM (Game-Server-Configs' `fivem/server.cfg`)
 * this step meets: the endpoints, the empty key LinuxGSM's check refuses, and a resource.
 */
const DEFAULT_CFG = [
  'endpoint_add_tcp "0.0.0.0:30120"',
  'endpoint_add_udp "0.0.0.0:30120"',
  "",
  "# Cfx.re license key (required). Every server needs its own key.",
  'sv_licenseKey ""',
  "",
  "ensure mapmanager",
  'sv_hostname "LinuxGSM"',
  "",
].join("\n");

/** LinuxGSM's check (check_config.sh, v26.6.0): server.cfg holds a non-empty `sv_licenseKey`. */
const LINUXGSM_CHECK = /^[ \t]*(set[ \t]+)?sv_licenseKey[ \t]+"?[^" ]/m;

/**
 * Stands in for LinuxGSM's entrypoint, `/app/entrypoint.sh`: logs each call (and in env.log
 * whether the key's variable reached it, in token.log whether the game agent's token did), and its
 * `auto-install` writes the default server.cfg (and FXServer's run.sh) into serverfiles.
 */
const FAKE_LINUXGSM = [
  "#!/bin/bash",
  'printf \'linuxgsm %s\\n\' "$*" >> "$OPSCREW_GAME_ROOT/calls.log"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR+set}`, in a script.
  'if [ -n "${FIVEM_LICENSE_KEY+set}" ]; then var=set; else var=unset; fi',
  'printf \'linuxgsm FIVEM_LICENSE_KEY %s\\n\' "$var" >> "$OPSCREW_GAME_ROOT/env.log"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR+set}`, in a script.
  'if [ -n "${GAMESRV_AGENT_TOKEN+set}" ]; then var=set; else var=unset; fi',
  'printf \'linuxgsm %s token %s\\n\' "$1" "$var" >> "$OPSCREW_GAME_ROOT/token.log"',
  'if [ "$1" = auto-install ]; then',
  '  mkdir -p "$OPSCREW_GAME_ROOT/data/serverfiles"',
  '  cp "$OPSCREW_GAME_ROOT/default.cfg" "$OPSCREW_GAME_ROOT/data/serverfiles/server.cfg"',
  '  : > "$OPSCREW_GAME_ROOT/data/serverfiles/run.sh"',
  '  exit "$FAKE_INSTALL_STATUS"',
  "fi",
  "",
].join("\n");

/**
 * Stands in for the shared entrypoint the step hands over to: logs its call and whether the key's
 * file was there as it started, in env.log whether the key's variable reached it, and in token.log
 * whether the game agent's token did.
 */
const FAKE_SHARED = [
  "#!/bin/sh",
  'if [ -f "$OPSCREW_GAME_ROOT/run/opscrew-fivem/license.cfg" ]; then file=yes; else file=no; fi',
  'printf \'shared %s [key file: %s]\\n\' "$*" "$file" >> "$OPSCREW_GAME_ROOT/calls.log"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR+set}`, in a script.
  'if [ -n "${FIVEM_LICENSE_KEY+set}" ]; then var=set; else var=unset; fi',
  'printf \'FIVEM_LICENSE_KEY %s\\n\' "$var" >> "$OPSCREW_GAME_ROOT/env.log"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR+set}`, in a script.
  'if [ -n "${GAMESRV_AGENT_TOKEN+set}" ]; then var=set; else var=unset; fi',
  'printf \'shared %s token %s\\n\' "$*" "$var" >> "$OPSCREW_GAME_ROOT/token.log"',
  "",
].join("\n");

/**
 * `chown` logs its call (tests don't run as root, and the game's user isn't there) and exits with
 * FAKE_CHOWN_STATUS, 0 unless a test sets it.
 */
const FAKE_CHOWN = [
  "#!/bin/sh",
  'printf \'%s\\n\' "$*" >> "$OPSCREW_GAME_ROOT/chown.log"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR:-0}`, in a script.
  'exit "${FAKE_CHOWN_STATUS:-0}"',
  "",
].join("\n");

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A container's root, its game not installed yet unless `cfg` is given as its server.cfg. */
function container(cfg?: string): string {
  const root = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "fivem-start-step-"));
  roots.push(root);
  for (const folder of ["app", "data", "bin", "usr/local/bin"]) {
    mkdirSync(join(root, folder), { recursive: true });
  }
  writeFileSync(join(root, "default.cfg"), DEFAULT_CFG);
  writeFileSync(join(root, "app", "entrypoint.sh"), FAKE_LINUXGSM);
  writeFileSync(join(root, "usr/local/bin/opscrew-game-entrypoint.sh"), FAKE_SHARED, {
    mode: 0o755,
  });
  writeFileSync(join(root, "bin", "chown"), FAKE_CHOWN, { mode: 0o755 });
  if (cfg !== undefined) {
    mkdirSync(join(root, "data", "serverfiles"));
    writeFileSync(join(root, "data", "serverfiles", "server.cfg"), cfg);
  }
  return root;
}

/** Starts the container: runs the step with the stand-ins first on the path. */
function start(
  root: string,
  options: {
    key?: string;
    agentToken?: string;
    args?: string[];
    installStatus?: number;
    chownStatus?: number;
    locale?: string;
  },
) {
  const path = 'PATH=$(cd -- "$OPSCREW_GAME_ROOT/bin" && pwd):$PATH; export PATH; exec sh "$@"';
  const result = spawnSync(SH, ["-c", path, "sh", SCRIPT, ...(options.args ?? [])], {
    encoding: "utf8",
    env: {
      ...process.env,
      OPSCREW_GAME_ROOT: root.replaceAll("\\", "/"),
      // As the image sets them: docker-linuxgsm's Dockerfile.
      USER: "linuxgsm",
      UID: "1000",
      GID: "1000",
      LGSM_SERVERFILES: "/data/serverfiles",
      GAMESERVER: "fivemserver",
      FAKE_INSTALL_STATUS: String(options.installStatus ?? 0),
      FAKE_CHOWN_STATUS: String(options.chownStatus ?? 0),
      ...(options.key !== undefined && { FIVEM_LICENSE_KEY: options.key }),
      ...(options.agentToken !== undefined && { GAMESRV_AGENT_TOKEN: options.agentToken }),
      ...(options.locale !== undefined && { LC_ALL: options.locale }),
    },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** The text of the file `name` under the container's root, undefined when it doesn't exist. */
function read(root: string, name: string): string | undefined {
  const path = join(root, name);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

function lines(root: string, name: string): string[] {
  return (read(root, name) ?? "").split("\n").filter((line) => line !== "");
}

/** Every file under `folder`, with its text. */
function everyFile(folder: string): [string, string][] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [path, readFileSync(path, "utf8")];
    });
}

const SERVER_CFG = "data/serverfiles/server.cfg";
const KEY_FILE = "run/opscrew-fivem/license.cfg";
const OURS = [
  "# OpsCrew: FXServer reads the Cfx.re license key from the vault at each start; keep these lines.",
  'sv_licenseKey "from-vault"',
  "exec /run/opscrew-fivem/license.cfg",
];

// Each case starts a shell or two, slow on Windows.
describe("FiveM's start step", { timeout: 60_000 }, () => {
  it("installs the game at its first start, adds its lines, writes the key, then hands over", () => {
    const root = container();
    const started = start(root, { key: KEY });
    expect(started.status).toBe(0);
    expect(lines(root, "calls.log")).toEqual(["linuxgsm auto-install", "shared  [key file: yes]"]);
    // Neither LinuxGSM's install nor the shared entrypoint inherits the key's variable.
    expect(lines(root, "env.log")).toEqual([
      "linuxgsm FIVEM_LICENSE_KEY unset",
      "FIVEM_LICENSE_KEY unset",
    ]);
    const cfg = read(root, SERVER_CFG) ?? "";
    expect(cfg).toBe(`${DEFAULT_CFG}${OURS.join("\n")}\n`);
    expect(cfg).toMatch(LINUXGSM_CHECK);
    expect(read(root, KEY_FILE)).toBe(`sv_licenseKey "${KEY}"\n`);
    // The file and its folder go to the game's user, as LinuxGSM's entrypoint numbers it.
    expect(lines(root, "chown.log")).toEqual([
      expect.stringMatching(
        /^-- 1000:1000 \S*\/run\/opscrew-fivem\/\.license\.\S+ \S*\/run\/opscrew-fivem$/,
      ),
    ]);
  });

  it("keeps the key out of the game's data and out of everything it prints", () => {
    const root = container();
    const started = start(root, { key: KEY });
    expect(started.output).not.toContain(KEY);
    for (const [path, text] of everyFile(join(root, "data"))) {
      expect(text, path).not.toContain(KEY);
    }
    for (const log of ["calls.log", "chown.log"]) expect(read(root, log)).not.toContain(KEY);
  });

  it.skipIf(process.platform === "win32")(
    "writes the key's file 0600 in a folder only its owner opens (0700)",
    () => {
      const root = container(DEFAULT_CFG);
      start(root, { key: KEY });
      expect(statSync(join(root, KEY_FILE)).mode & 0o777).toBe(0o600);
      expect(statSync(join(root, "run/opscrew-fivem")).mode & 0o777).toBe(0o700);
    },
  );

  it("adds its lines once, however often the game starts, and leaves the operator's alone", () => {
    const edited = DEFAULT_CFG.replace('sv_hostname "LinuxGSM"', 'sv_hostname "Our server"');
    const root = container(edited);
    for (let i = 0; i < 3; i++) expect(start(root, { key: KEY }).status).toBe(0);
    const cfg = read(root, SERVER_CFG) ?? "";
    expect(cfg).toBe(`${edited}${OURS.join("\n")}\n`);
    for (const line of OURS) expect(cfg.split("\n").filter((l) => l === line)).toHaveLength(1);
    expect(lines(root, "calls.log")).toEqual([
      "shared  [key file: yes]",
      "shared  [key file: yes]",
      "shared  [key file: yes]",
    ]);

    // The operator adds a line after the step's; a later start keeps it and adds nothing.
    writeFileSync(join(root, SERVER_CFG), `${cfg}ensure chat\r\n`);
    start(root, { key: KEY });
    expect(read(root, SERVER_CFG)).toBe(`${cfg}ensure chat\r\n`);
  });

  it("keeps an operator's line that isn't UTF-8 when it adds its lines, under a UTF-8 locale", () => {
    // A hostname saved in Windows-1252: under a UTF-8 locale, grep reads the file as binary.
    const before = Buffer.concat([
      Buffer.from(DEFAULT_CFG.replace('sv_hostname "LinuxGSM"', 'sv_hostname "Café"'), "latin1"),
      Buffer.from("ensure chat\n"),
    ]);
    const root = container("");
    writeFileSync(join(root, SERVER_CFG), before);
    expect(start(root, { key: KEY, locale: "C.UTF-8" }).status).toBe(0);
    expect(readFileSync(join(root, SERVER_CFG))).toEqual(
      Buffer.concat([before, Buffer.from(`${OURS.join("\n")}\n`)]),
    );
  });

  it("counts its exec line when the file has Windows line endings", () => {
    const crlf = `${DEFAULT_CFG}${OURS.join("\n")}\n`.replaceAll("\n", "\r\n");
    const root = container(crlf);
    start(root, { key: KEY });
    expect(read(root, SERVER_CFG)).toBe(crlf);
  });

  it("puts its lines back at the end when the operator removed the exec line", () => {
    const root = container(`${DEFAULT_CFG}${OURS.slice(0, 2).join("\n")}\nensure chat`);
    start(root, { key: KEY });
    expect(read(root, SERVER_CFG)).toBe(`${DEFAULT_CFG}ensure chat\n${OURS.join("\n")}\n`);
  });

  it("puts both its lines back, once each, when the operator removed only the placeholder", () => {
    const root = container(`${DEFAULT_CFG}${OURS[0]}\n${OURS[2]}\nensure chat\n`);
    for (let i = 0; i < 2; i++) start(root, { key: KEY });
    const cfg = read(root, SERVER_CFG) ?? "";
    expect(cfg).toBe(`${DEFAULT_CFG}ensure chat\n${OURS.join("\n")}\n`);
    for (const line of OURS) expect(cfg.split("\n").filter((l) => l === line)).toHaveLength(1);
  });

  it("hands over without the key's variable, at a start and for a LinuxGSM command", () => {
    const root = container(DEFAULT_CFG);
    start(root, { key: KEY });
    start(root, { key: KEY, args: ["update"] });
    expect(lines(root, "env.log")).toEqual(["FIVEM_LICENSE_KEY unset", "FIVEM_LICENSE_KEY unset"]);
  });

  it("drops the game agent's token before LinuxGSM's install and the handover", () => {
    // The app's variables reach the game's container too; the token is the agent worker's.
    const root = container();
    expect(start(root, { key: KEY, agentToken: "the-agent-token" }).status).toBe(0);
    start(root, { key: KEY, agentToken: "the-agent-token", args: ["update"] });
    expect(lines(root, "token.log")).toEqual([
      "linuxgsm auto-install token unset",
      "shared  token unset",
      "shared update token unset",
    ]);
  });

  it("leaves no key-bearing file when it can't write the key's file, says so, and starts", () => {
    const root = container(DEFAULT_CFG);
    const started = start(root, { key: KEY, chownStatus: 1 });
    expect(started.status).toBe(0);
    expect(lines(root, "chown.log")).toHaveLength(1);
    expect(readdirSync(join(root, "run/opscrew-fivem"))).toEqual([]);
    expect(started.output).toContain("couldn't write the license key's file");
    expect(started.output).not.toContain(KEY);
    for (const [path, text] of everyFile(root)) expect(text, path).not.toContain(KEY);
    expect(lines(root, "calls.log")).toEqual(["shared  [key file: no]"]);
  });

  it("writes no key file without a key in the vault, removes an earlier one, and says why", () => {
    const root = container(DEFAULT_CFG);
    start(root, { key: KEY });
    expect(read(root, KEY_FILE)).toBeDefined();
    const started = start(root, {});
    expect(started.status).toBe(0);
    expect(read(root, KEY_FILE)).toBeUndefined();
    expect(started.output).toContain("the vault holds no Cfx.re license key (FIVEM_LICENSE_KEY)");
    expect(lines(root, "calls.log").at(-1)).toBe("shared  [key file: no]");
    // LinuxGSM's check still passes on the placeholder; FXServer then fails its license check.
    expect(read(root, SERVER_CFG)).toMatch(LINUXGSM_CHECK);
  });

  it("refuses a key that could reach FXServer as another command, and never prints it", () => {
    for (const key of [`${KEY}" ; quit "`, `${KEY}\nquit`, `${KEY} x`, "a;b"]) {
      const root = container(DEFAULT_CFG);
      const started = start(root, { key });
      expect(started.status).toBe(0);
      expect(read(root, KEY_FILE)).toBeUndefined();
      expect(existsSync(join(root, "run/opscrew-fivem"))).toBe(false);
      expect(started.output).toContain("holds a character other than letters, digits");
      expect(started.output).not.toContain(key);
      expect(lines(root, "calls.log")).toEqual(["shared  [key file: no]"]);
    }
  });

  it("goes on to start when LinuxGSM's install fails, saying so", () => {
    const root = container();
    const started = start(root, { key: KEY, installStatus: 3 });
    expect(started.output).toContain("LinuxGSM's install failed (exit status 3)");
    expect(lines(root, "calls.log").at(-1)).toBe("shared  [key file: yes]");
  });

  it("only hands over a LinuxGSM command given as arguments", () => {
    const root = container(DEFAULT_CFG);
    const started = start(root, { key: KEY, args: ["update"] });
    expect(started.status).toBe(0);
    expect(started.output).toBe("");
    expect(lines(root, "calls.log")).toEqual(["shared update [key file: no]"]);
    expect(read(root, SERVER_CFG)).toBe(DEFAULT_CFG);
  });
});
