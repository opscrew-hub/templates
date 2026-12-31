import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CatalogEntry, declaredApp, generate, validateCatalog } from "../../schema/src/index";
import { coreCheck, NEXT_CORE } from "../core-check";
import { readTree } from "../read-tree";
import { AGENT_COMMAND, NODE_IMAGE, starterModsScript } from "./generate";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const ID = "game-tmodloader";

/** The game agent's build: the one the Minecraft loader templates carry. */
const NATIVE_AGENT_SHA256 = "e64987820fbd2e10490676e196b97106db0cdb130f585d97aa6f76a295530638";
/** `tModLoader.zip` of the pinned release, as GitHub publishes its SHA-256. */
const RELEASE_SHA256 = "dea9c28d015997e2f6f4222f29112cf62d456d3be183b088421ef00bf30fd7d4";

/** Finds POSIX `sh` on PATH or in Git for Windows' standard location. */
const SH = ["sh", "C:\\Program Files\\Git\\usr\\bin\\sh.exe"].find(
  (bin) => (bin === "sh" || existsSync(bin)) && spawnSync(bin, ["-c", "exit 0"]).status === 0,
);

const tmp = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "opscrew-tml-"));
let entry: CatalogEntry;

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", `templates/${ID}`]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  entry = result.templates.find(({ template }) => template.id === ID) as CatalogEntry;
}, 30_000);

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe(ID, () => {
  it("is offered, and pins both images", () => {
    const { template } = entry;
    expect(template.stage).toBe("available");
    expect(template.images.app).toMatchObject({
      repository: "mcr.microsoft.com/dotnet/runtime",
      tag: "8.0.34-bookworm-slim",
    });
    expect(template.images.node).toEqual(NODE_IMAGE);
    expect(template.workers).toEqual([{ name: "agent", command: AGENT_COMMAND, memoryMb: 128 }]);
  });

  it("downloads the release of its version and checks its hash before unpacking it", () => {
    const dockerfile = entry.files.Dockerfile ?? "";
    expect(dockerfile).toContain(
      `https://github.com/tModLoader/tModLoader/releases/download/${entry.template.version}/tModLoader.zip`,
    );
    expect(dockerfile).toContain(RELEASE_SHA256);
    expect(dockerfile.indexOf("sha256sum --check")).toBeLessThan(dockerfile.indexOf("unzip -q"));
  });

  it("carries SteamCMD from Valve's archive, checked by its hash, and the mod install script", () => {
    const dockerfile = entry.files.Dockerfile ?? "";
    const archive = dockerfile.indexOf(
      "https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz",
    );
    const checked = dockerfile.indexOf("sha256sum --check", archive);
    expect(archive).toBeGreaterThan(-1);
    expect(checked).toBeGreaterThan(archive);
    expect(checked).toBeLessThan(dockerfile.indexOf("tar -xzf /tmp/steamcmd.tar.gz"));
    expect(entry.files["gamesrv-mods.sh"]).toBe(starterModsScript("tmodloader"));
    expect(dockerfile).toContain(
      "\nCOPY --chown=root:root --chmod=0755 gamesrv-mods.sh /opt/gamesrv/mods.sh\n",
    );
    // What the script and SteamCMD need is in the image that runs, not only where it's built.
    const last = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));
    expect(last).toMatch(/apt-get install[^\n]* ca-certificates curl lib32gcc-s1 /);
    expect(last).toContain("\nCOPY --from=release --chown=root:root /opt/steamcmd /opt/steamcmd\n");
    expect(last).toContain(
      "\nCOPY --chown=root:root --chmod=0755 opscrew-steamcmd.sh /usr/local/bin/steamcmd\n",
    );
    // The year and month of the release, which the script picks a mod's build by.
    const [, month] = /^v(\d{4}\.\d{1,2})\./.exec(entry.template.version) ?? [];
    expect(dockerfile).toContain(`\nENV TMODLOADER_VERSION=${month}\n`);
  });

  it("refuses to build on anything but amd64, before it downloads anything", () => {
    const dockerfile = entry.files.Dockerfile ?? "";
    const guard = dockerfile.indexOf('if [ "$(dpkg --print-architecture)" != amd64 ]');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(dockerfile.indexOf("apt-get"));
    expect(entry.template.summary).toContain("amd64");
  });

  it("tells its users how mods get in, and that its .NET is out of support", () => {
    expect(entry.template.storage?.[0]?.purpose).toMatch(/`\.tmod`.*`Mods\/enabled\.json`/);
    expect(entry.template.summary).toContain("mods from the Steam Workshop");
    expect(entry.template.summary).toContain("2026-11-10");
  });

  it("names no port to ping, so its state is its container's", () => {
    const { template } = entry;
    const envs = template.settings?.map(({ env }) => env);
    expect(envs).not.toContain("GAMESRV_PING_PORT");
    expect(envs).not.toContain("OPSCREW_GAME_ROOT");
    expect(template.extensions?.gamesrv).toEqual({
      gameId: "tmodloader",
      engine: "docker-native",
      linuxgsmCode: null,
      rconSupported: false,
      srvSupported: false,
      a2sQueryProtection: false,
      editableConfigs: [],
      modFolders: [],
      allowedActions: ["start", "stop", "restart", "backup", "command", "config", "status"],
      broadcastCommand: "say {message}",
    });
  });

  it("attaches the console and adds only the capabilities it needs to leave root", () => {
    const { template, files, sampleInputs } = entry;
    const result = generate(template, files, sampleInputs, {
      commit: "0".repeat(40),
      coreVersion: NEXT_CORE,
    });
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    expect(result.generation.blockers).toEqual([]);
    expect(declaredApp(result.generation.declared).app.capAdd).toEqual([
      "CHOWN",
      "SETUID",
      "SETGID",
    ]);
    expect(declaredApp(result.generation.declared).game).toEqual({ console: "attach" });
    expect(coreCheck(result.generation.declared, NEXT_CORE)).toEqual({ ok: true });
    expect(result.generation.agentSecrets).toEqual([
      { env: "GAMESRV_AGENT_TOKEN", module: "gamesrv" },
    ]);
  });

  it("carries the game agent's build byte for byte", () => {
    const agent = entry.files["opscrew-game-agent.mjs"] ?? "";
    expect(createHash("sha256").update(agent).digest("hex")).toBe(NATIVE_AGENT_SHA256);
  });
});

// Run as a normal user: these cover what comes after the script has left root.
describe.skipIf(!SH || process.getuid?.() === 0)(`${ID}'s entrypoint`, () => {
  const root = join(tmp, "root");
  const posix = root
    .replaceAll("\\", "/")
    .replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`);
  const config = join(root, "data/serverconfig.txt");
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion
  const token = 'echo "token ${GAMESRV_AGENT_TOKEN-UNSET}${TML_SERVER_PASSWORD+ and password}"';
  const PASSWORD = "fixture-join-password";

  const run = (args: string[] = [], env: Record<string, string> = {}) =>
    spawnSync(
      SH as string,
      // The shell puts the fake `dotnet` first, since only it knows its own form of PATH.
      ["-c", 'PATH="$OPSCREW_GAME_ROOT/bin:$PATH" exec sh "$0" "$@"', `${posix}/entry.sh`, ...args],
      {
        env: {
          ...process.env,
          OPSCREW_GAME_ROOT: posix,
          GAMESRV_AGENT_TOKEN: "placeholder",
          TML_SERVER_PASSWORD: PASSWORD,
          ...env,
        },
        input: "say hi\n",
        encoding: "utf8",
      },
    );

  beforeAll(() => {
    for (const dir of [
      "bin",
      "tmp",
      "data",
      "home",
      "opt/tmodloader",
      "opt/opscrew-game-agent",
      "opt/gamesrv",
      "opt/steamcmd",
    ]) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    writeFileSync(join(root, "entry.sh"), entry.files["opscrew-game-entrypoint.sh"] ?? "");
    const script = (path: string, body: string) => {
      writeFileSync(join(root, path), `#!/bin/sh\n${body}\n`);
      chmodSync(join(root, path), 0o755);
    };
    script("bin/dotnet", `${token}; echo "in $(pwd)"; echo "args $*"; cat "$4"; cat; exit 7`);
    script("opt/opscrew-game-agent/node", `${token}; echo "args $*"`);
    // Stands for the ten minutes. STOP: the server is stopped meanwhile.
    script(
      "bin/sleep",
      'echo "sleep $1" >&2; [ -z "$STOP" ] || { kill -TERM "$PPID"; exec tail -f /dev/null; }',
    );
    writeFileSync(join(root, "opt/gamesrv/mods.sh"), entry.files["gamesrv-mods.sh"] ?? "");
    chmodSync(join(root, "opt/gamesrv/mods.sh"), 0o755);
    writeFileSync(join(root, "steamcmd.sh"), entry.files["opscrew-steamcmd.sh"] ?? "");
    script("opt/steamcmd/steamcmd.sh", 'echo "from $0 args $*"; echo updated >> "$0.log"; exit 5');
  });

  it("installs the mods before the game, without the password, and waits when that fails again", () => {
    const mods = join(root, "opt/gamesrv/mods.sh");
    const starter = readFileSync(mods, "utf8");
    try {
      writeFileSync(mods, `#!/bin/sh\n${token}; ls "$OPSCREW_GAME_ROOT/data/steamapps"\n`);
      const ok = run();
      expect(ok.stdout).toMatch(/^token UNSET\nworkshop\ntoken UNSET\nin .*\/opt\/tmodloader$/m);
      expect(ok.status).toBe(7);
      writeFileSync(mods, "#!/bin/sh\necho 'GameSrv mods: no space' >&2\nexit 3\n");
      const failed = run();
      expect(failed.status).toBe(1);
      expect(failed.stdout).toBe("");
      expect(failed.stderr).toMatch(/^GameSrv mods: no space\nOpsCrew: the server doesn't start/);
      expect(failed.stderr).toContain("or deploy again if the deploy failed");
      expect(failed.stderr).not.toContain("sleep");
      const again = run();
      expect(again.status).toBe(1);
      expect(again.stderr).toContain("the next try is in 10 minutes");
      expect(again.stderr).toContain("sleep 600\n");
      // A stop ends the wait.
      expect(run([], { STOP: "yes" }).status).toBe(143);
      // Once the mods are in, the next failure is a first one again.
      writeFileSync(mods, starter);
      expect(run().status).toBe(7);
      writeFileSync(mods, "#!/bin/sh\nexit 3\n");
      expect(run().stderr).not.toContain("10 minutes");
    } finally {
      writeFileSync(mods, starter);
      // The tests below begin before the first start.
      rmSync(config, { force: true });
    }
  });

  it("runs SteamCMD from a copy in the user's home, which keeps its own updates", () => {
    const steam = () =>
      spawnSync(SH as string, ["-c", 'exec sh "$0" "$@"', `${posix}/steamcmd.sh`, "+quit"], {
        env: { ...process.env, OPSCREW_GAME_ROOT: posix, HOME: `${posix}/home` },
        encoding: "utf8",
      });
    for (let i = 0; i < 2; i += 1) {
      expect(steam()).toMatchObject({
        stdout: `from ${posix}/home/steamcmd/steamcmd.sh args +quit\n`,
        status: 5,
      });
    }
    expect(readFileSync(join(root, "home/steamcmd/steamcmd.sh.log"), "utf8")).toBe(
      "updated\nupdated\n",
    );
    expect(existsSync(join(root, "opt/steamcmd/steamcmd.sh.log"))).toBe(false);
  });

  it("gives the agent's token to the agent's own command only, and the password to none", () => {
    const node = `${posix}/opt/opscrew-game-agent/node`;
    const agent = `${posix}/opt/opscrew-game-agent/opscrew-game-agent.mjs`;
    expect(run([node, agent]).stdout).toBe(`token placeholder\nargs ${agent}\n`);
    expect(run([node, "-e", "1"]).stdout).toBe("token UNSET\nargs -e 1\n");
    expect(existsSync(config)).toBe(false);
  });

  it("starts the game with a new settings file, its console and its own exit code", () => {
    const game = run([], { WORLD_SIZE: "3", WORLD_DIFFICULTY: "1" });
    expect(game.stderr).toBe("");
    expect(game.stdout).toContain("token UNSET\n");
    expect(game.stdout).toMatch(/^in .*\/opt\/tmodloader$/m);
    expect(game.stdout).toContain(
      `args tModLoader.dll -server -config ${posix}/tmp/opscrew-serverconfig.txt -tmlsavedirectory ${posix}/data -steamworkshopfolder ${posix}/data/steamapps/workshop -nosteam -noupnp\n`,
    );
    // The settings the game reads are the owner's, with the password, and no log or list has it.
    expect(game.stdout.match(/^password=.*$/gm)).toEqual([`password=${PASSWORD}`]);
    expect(game.stdout).toContain("autocreate=3\n");
    if (process.platform !== "win32") {
      expect(statSync(join(root, "tmp/opscrew-serverconfig.txt")).mode & 0o777).toBe(0o600);
    }
    expect(game.stdout).toContain("say hi\n");
    expect(game.status).toBe(7);
    expect(readFileSync(config, "utf8").split("\n")).toEqual(
      expect.arrayContaining(["autocreate=3", "difficulty=1", "port=7777", "upnp=0", "password="]),
    );
    expect(existsSync(`${config}.new`)).toBe(false);
  });

  it.each([
    "password=owners\r\n",
    "motd=mine\nPassword=owners\n",
    "motd=mine\rPASSWORD=owners\rport=7777\r",
    "password=owners\npassword=\n",
  ])("starts with the owner's own password from the settings file %j", (text) => {
    const copy = join(root, "tmp/opscrew-serverconfig.txt");
    writeFileSync(copy, "password=an earlier start's\n");
    writeFileSync(config, text);
    const game = run([], { TML_SERVER_PASSWORD: "" });
    expect(game.stdout).toContain(`-config ${posix}/data/serverconfig.txt `);
    expect(game.stdout).toContain(text);
    expect(game.status).toBe(7);
    expect(existsSync(copy)).toBe(false);
  });

  it.each([
    "motd=mine\npassword=\t\n",
    "password=\rmotd=mine\r",
    "PASSWORD= \r\nmotd=mine\r\n",
    "motd=mine\n password=not at the line's start\n",
  ])("gives the project's password when the settings file has none: %j", (text) => {
    writeFileSync(config, text);
    const game = run();
    expect(game.stdout.match(/^password=.*$/gim)).toEqual([`password=${PASSWORD}`]);
    expect(game.stdout).toMatch(/^motd=mine$/m);
    expect(readFileSync(config, "utf8")).toBe(text);
  });

  it.each([
    ["", "isn't set"],
    ["abcd", "is shorter than 5 characters"],
    ["two words", "has a space"],
    ["pässword", "or another character"],
    ["-password", "begins with '-'"],
  ])("doesn't start with the password %j", (password, reason) => {
    writeFileSync(config, "password=\n");
    const game = run([], { TML_SERVER_PASSWORD: password });
    expect(game.status).toBe(1);
    expect(game.stdout).toBe("");
    expect(game.stderr).toContain("(TML_SERVER_PASSWORD)");
    expect(game.stderr).toContain(reason);
  });

  it("never writes the settings file again", () => {
    writeFileSync(config, "motd=mine\n");
    run([], { WORLD_SIZE: "1" });
    expect(readFileSync(config, "utf8")).toBe("motd=mine\n");
  });
});
