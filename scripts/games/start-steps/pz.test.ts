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

/** Project Zomboid's start step, which the generator puts in the template before the shared one. */
const SCRIPT = fileURLToPath(new URL("./pz.sh", import.meta.url));
const SH =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
    ? "C:\\Program Files\\Git\\bin\\sh.exe"
    : "sh";

/** The project's admin password, and another in LinuxGSM's settings. */
const PASSWORD = "fixture-admin-password";
const SETTING = "fixture-other-password";

/** Stands in for the shared entrypoint the step hands over to: logs its call and the variables. */
const FAKE_SHARED = [
  "#!/bin/sh",
  'printf \'shared %s\\n\' "$*" >> "$OPSCREW_GAME_ROOT/calls.log"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR+set}`, in a script.
  'printf \'token %s\\n\' "${GAMESRV_AGENT_TOKEN+set}" >> "$OPSCREW_GAME_ROOT/calls.log"',
  "",
].join("\n");

/**
 * Stands in for the game: logs each argument on its own line, and whether it has the variable;
 * prints each argument as the game's launcher does, then a line of its own, on both outputs, and
 * the console command it reads.
 */
const FAKE_GAME = [
  "#!/bin/sh",
  'printf \'%s\\n\' "$@" > "$OPSCREW_GAME_ROOT/game.args"',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR+set}`, in a script.
  'printf \'variable %s\\n\' "${PZ_ADMIN_PASSWORD+set}" > "$OPSCREW_GAME_ROOT/game.env"',
  "printf 'pzexe: arg: %s\\n' \"$@\"",
  "printf 'LOG: the owners list, %s\\n' \"$*\" >&2",
  "read -r command && printf 'command %s\\n' \"$command\"",
  "",
].join("\n");

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A container's root; `config` is LinuxGSM's _default.cfg, or `null` without one. */
function container(config: string | null = `adminpassword="${SETTING}"\nmaxbackups="4"\n`): string {
  const root = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "pz-start-step-"));
  roots.push(root);
  mkdirSync(join(root, "usr/local/bin"), { recursive: true });
  mkdirSync(join(root, "data/config-lgsm/pzserver"), { recursive: true });
  writeFileSync(join(root, "usr/local/bin/opscrew-game-entrypoint.sh"), FAKE_SHARED, {
    mode: 0o755,
  });
  writeFileSync(join(root, "start-server.sh"), FAKE_GAME, { mode: 0o755 });
  if (config !== null) {
    writeFileSync(join(root, "data/config-lgsm/pzserver/_default.cfg"), config);
  }
  return root;
}

function run(root: string, args: string[], password: string | undefined = PASSWORD, input = "") {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    OPSCREW_GAME_ROOT: root.replaceAll("\\", "/"),
    GAMESERVER: "pzserver",
    GAMESRV_AGENT_TOKEN: "fixture-agent-token",
    PZ_ADMIN_PASSWORD: password,
  };
  if (password === undefined) delete env.PZ_ADMIN_PASSWORD;
  const result = spawnSync(SH, [SCRIPT.replaceAll("\\", "/"), ...args], {
    encoding: "utf8",
    env,
    input,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** Starts the game as LinuxGSM does through `preexecutable`; answers the arguments it got. */
function launch(root: string, args: string[], password?: string) {
  const game = `${root.replaceAll("\\", "/")}/start-server.sh`;
  const result = run(root, ["--launch-game", game, ...args], password, "save\n");
  return { ...result, args: lines(root, "game.args") };
}

function lines(root: string, name: string): string[] {
  const path = join(root, name);
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").slice(0, -1) : [];
}

/** Passwords the server doesn't start with, and what the message says. */
const REFUSED: [string, string, string][] = [
  ["an empty password", "", "isn't set"],
  ["one of 11 characters", "a".repeat(11), "is shorter than 12 characters"],
  ["one with a space", "fixture admin password", "has a space or another character"],
  ["one with a letter outside ASCII", "fixture-admin-pässword", "has a space or another character"],
  ["one that begins with a dash", "-fixture-admin-password", "begins with '-'"],
];

// Each case starts a few shells, slow on Windows.
describe("Project Zomboid's start step", { timeout: 60_000 }, () => {
  it("hands over to the shared entrypoint, without the game agent's token", () => {
    const root = container();
    const started = run(root, []);
    expect(started.status).toBe(0);
    expect(lines(root, "calls.log")).toEqual(["shared ", "token "]);
    expect(started.output).toContain(
      "the admin password is the project's secret PZ_ADMIN_PASSWORD\n",
    );
    expect(started.output).not.toContain(PASSWORD);
  });

  it.each(REFUSED)("doesn't start with %s, and says why without it", (_name, password, reason) => {
    const root = container();
    for (const result of [run(root, [], password), launch(root, ["-port", "1"], password)]) {
      expect(result.status).toBe(1);
      expect(result.output).toContain("its admin password (PZ_ADMIN_PASSWORD)");
      expect(result.output).toContain(reason);
      if (password !== "") expect(result.output).not.toContain(password);
    }
    expect(lines(root, "calls.log")).toEqual([]);
    expect(lines(root, "game.args")).toEqual([]);
  });

  it("starts with a password of 12 characters", () => {
    const root = container();
    expect(run(root, [], "a".repeat(12)).status).toBe(0);
    expect(lines(root, "calls.log")).toEqual(["shared ", "token "]);
  });

  it("hands a LinuxGSM command over as it is", () => {
    const root = container();
    expect(run(root, ["update"], "").status).toBe(0);
    expect(lines(root, "calls.log")).toEqual(["shared update", "token "]);
  });

  it("has LinuxGSM's own setting be random, once, and leaves the rest of common.cfg as it was", () => {
    const root = container();
    const common = join(root, "data/config-lgsm/pzserver/common.cfg");
    writeFileSync(common, 'maxbackups="2"');
    for (const args of [[], ["update"], []]) expect(run(root, args).status).toBe(0);
    const written = readFileSync(common, "utf8");
    expect(written.startsWith('maxbackups="2"\n# The admin password is')).toBe(true);
    expect(written.match(/adminpassword=/g)).toHaveLength(1);
    // LinuxGSM's scripts read the file as shell code, each time they run.
    const read = () =>
      spawnSync(SH, ["-c", '. ./common.cfg; printf %s "$adminpassword"'], {
        cwd: join(root, "data/config-lgsm/pzserver"),
        encoding: "utf8",
      }).stdout;
    const values = [read(), read()];
    for (const value of values) expect(value).toMatch(/^not-used-[0-9a-f]{32}$/);
    expect(values[0]).not.toBe(values[1]);
    const game = launch(root, ["-adminpassword", values[0] as string]);
    expect(game.args).toEqual(["-adminpassword", PASSWORD]);
  });

  it("makes common.cfg before LinuxGSM's first start", () => {
    const root = container(null);
    rmSync(join(root, "data/config-lgsm"), { recursive: true });
    expect(run(root, []).status).toBe(0);
    expect(lines(root, "data/config-lgsm/pzserver/common.cfg")).toContain(
      "# The admin password is the project's secret PZ_ADMIN_PASSWORD. This one isn't used.",
    );
  });

  it.each(["common.cfg", "secrets-common.cfg", "pzserver.cfg", "secrets-pzserver.cfg"])(
    "leaves a password the owner set in %s alone",
    (name) => {
      const root = container();
      const file = join(root, "data/config-lgsm/pzserver", name);
      writeFileSync(file, ' adminpassword="owners"\n');
      expect(run(root, []).status).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(' adminpassword="owners"\n');
      if (name !== "common.cfg") {
        expect(existsSync(join(root, "data/config-lgsm/pzserver/common.cfg"))).toBe(false);
      }
    },
  );

  // Windows needs a privilege for symbolic links.
  it.skipIf(process.platform === "win32")("leaves a link alone, and starts", () => {
    const root = container();
    writeFileSync(join(root, "other.cfg"), "other\n");
    symlinkSync(join(root, "other.cfg"), join(root, "data/config-lgsm/pzserver/common.cfg"));
    const started = run(root, []);
    expect(started.status).toBe(0);
    expect(started.output).toContain("couldn't write to /data/config-lgsm/pzserver/common.cfg");
    expect(readFileSync(join(root, "other.cfg"), "utf8")).toBe("other\n");
  });

  it("doesn't start when LinuxGSM's config sets another preexecutable", () => {
    const root = container();
    const file = join(root, "data/config-lgsm/pzserver/pzserver.cfg");
    writeFileSync(file, '# preexecutable="nice"\n');
    expect(run(root, []).status).toBe(0);
    writeFileSync(file, 'preexecutable="nice"\n');
    const started = run(root, []);
    expect(started.status).toBe(1);
    expect(started.output).toContain(
      "/data/config-lgsm/pzserver/pzserver.cfg sets preexecutable, so the game would start without the project's admin password",
    );
    expect(lines(root, "calls.log")).toEqual(["shared ", "token "]);
  });

  it("gives the game the project's password in the option's place, and not the variable", () => {
    const root = container();
    const game = launch(root, ["-servername", "my server", "-adminpassword", SETTING]);
    expect(game.status).toBe(0);
    expect(game.args).toEqual(["-servername", "my server", "-adminpassword", PASSWORD]);
    expect(lines(root, "game.env")).toEqual(["variable "]);
  });

  it("keeps the password out of the game's output, and the output and the console as they are", () => {
    const game = launch(container(), ["-port", "1", "-adminpassword", SETTING]);
    expect(game.output.split("\n")).toEqual([
      "pzexe: arg: -port",
      "pzexe: arg: 1",
      "pzexe: arg: -adminpassword",
      "pzexe: arg: [admin password]",
      "LOG: the owners list, -port 1 -adminpassword [admin password]",
      "command save",
      "",
    ]);
  });

  it("finds a password with characters sed gives a meaning", () => {
    const password = "a.*[b]^$/\\c&d+(e)";
    const game = launch(container(), ["-port", "1"], password);
    expect(game.args).toEqual(["-port", "1", "-adminpassword", password]);
    expect(game.output).toContain("pzexe: arg: [admin password]\n");
    expect(game.output).not.toContain(password);
  });

  it.each<[string, string[], string[]]>([
    ["LinuxGSM's setting is empty", ["-adminpassword", "NOT", "SET", "-a"], ["-a"]],
    ["the option is empty at the end", ["-a", "-adminpassword"], ["-a"]],
    ["the option is empty before another", ["-adminpassword", "-port", "1"], ["-port", "1"]],
    ["the option isn't there", ["-port", "1"], ["-port", "1"]],
    ["the option is there twice", ["-adminpassword", SETTING, "-adminpassword", SETTING], []],
  ])("gives the game the project's password when %s", (_name, args, kept) => {
    const game = launch(container(), args);
    expect(game.args).toEqual([...kept, "-adminpassword", PASSWORD]);
  });

  it("keeps a password the owner set in LinuxGSM's config", () => {
    const game = launch(container(), ["-adminpassword", "owners"]);
    expect(game.args).toEqual(["-adminpassword", "owners"]);
    expect(game.output).toContain("the one set in LinuxGSM's config");
    expect(game.output).toContain("pzexe: arg: [admin password]\n");
    // A short word may be in any line, so only the launcher's own lines are changed.
    expect(game.output).toContain("LOG: the owners list,");
  });

  it.each<[string, string | null]>([
    ["is missing", null],
    ["doesn't give the setting as expected", "adminpassword='fixture-other-password'\n"],
  ])("gives the game the project's password when _default.cfg %s", (_name, config) => {
    const game = launch(container(config), ["-adminpassword", SETTING]);
    expect(game.args).toEqual(["-adminpassword", PASSWORD]);
  });
});
