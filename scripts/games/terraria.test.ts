import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type CatalogEntry, declaredApp, generate, validateCatalog } from "../../schema/src/index";
import { coreCheck, NEXT_CORE } from "../core-check";
import { readTree } from "../read-tree";
import { AGENT_COMMAND, NODE_IMAGE } from "./generate";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const ID = "game-terraria";

/** The docker-native game agent's build (same file as tModLoader and the Minecraft loaders). */
const NATIVE_AGENT_SHA256 = "e64987820fbd2e10490676e196b97106db0cdb130f585d97aa6f76a295530638";
/** `terraria-server-1462.zip` from terraria.org, verified against its SHA-256 before unpacking. */
const RELEASE_SHA256 = "51a1f96c9f2c781cfaa28bd2467d4d11427fad3da90c3e6d21984ba6278deb80";
const RELEASE_URL =
  "https://terraria.org/api/download/pc-dedicated-server/terraria-server-1462.zip";

/** Finds POSIX `sh` on PATH or in Git for Windows' standard location. */
const SH = ["sh", "C:\\Program Files\\Git\\usr\\bin\\sh.exe"].find(
  (bin) => (bin === "sh" || existsSync(bin)) && spawnSync(bin, ["-c", "exit 0"]).status === 0,
);

const tmp = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "opscrew-terraria-"));
let entry: CatalogEntry;

beforeAll(async () => {
  const result = validateCatalog(await readTree(ROOT, ["catalog.yaml", `templates/${ID}`]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  entry = result.templates.find(({ template }) => template.id === ID) as CatalogEntry;
}, 30_000);

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe(ID, () => {
  it("is offered, pins both images, and declares its upgrade note", () => {
    const { template } = entry;
    expect(template.stage).toBe("available");
    expect(template.version).toBe("1.4.6.2");
    expect(template.images.app).toMatchObject({
      repository: "docker.io/library/debian",
      tag: "trixie-slim",
    });
    expect(template.images.node).toEqual(NODE_IMAGE);
    expect(template.workers).toEqual([{ name: "agent", command: AGENT_COMMAND, memoryMb: 128 }]);
    expect(template.upgradeNote).toContain("Steam");
    expect(template.upgradeNote).toContain("join password");
    expect(template.upgradeNote).toContain("refuses to start");
    expect(template.storage?.[0]?.purpose).toContain("Worlds/world.wld");
    const script = entry.files["opscrew-game-entrypoint.sh"] ?? "";
    expect(script.indexOf("trap stop_server TERM INT")).toBeGreaterThan(-1);
    expect(script.indexOf("trap stop_server TERM INT")).toBeLessThan(
      script.indexOf("./TerrariaServer.bin.x86_64"),
    );
  });

  it("downloads the official zip from terraria.org and checks its SHA-256 before unpacking", () => {
    const dockerfile = entry.files.Dockerfile ?? "";
    expect(dockerfile).toContain(RELEASE_URL);
    expect(dockerfile).toContain(RELEASE_SHA256);
    expect(dockerfile.indexOf("sha256sum --check")).toBeLessThan(dockerfile.indexOf("unzip -q"));
    // The downloaded archive stays only in the build stage and is removed after unpacking.
    expect(dockerfile).toContain("rm -rf /tmp/terraria-server.zip");
    const finalStage = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));
    expect(finalStage).not.toContain("terraria-server.zip");
  });

  it("refuses to build on anything but amd64, before it downloads anything", () => {
    const dockerfile = entry.files.Dockerfile ?? "";
    const guard = dockerfile.indexOf('if [ "$(dpkg --print-architecture)" != amd64 ]');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(dockerfile.indexOf("apt-get"));
    expect(entry.template.summary).toContain("amd64");
  });

  it("asks for world name, size, difficulty, player limit, MOTD, and keeps the join password secret", () => {
    const { template } = entry;
    const settingKeys = (template.settings ?? []).map(({ key }) => key);
    expect(settingKeys).toEqual(
      expect.arrayContaining([
        "world-name",
        "world-size",
        "world-difficulty",
        "max-players",
        "motd",
        "agent-gamesrv-url",
        "agent-server-id",
        "agent-data-dir",
      ]),
    );
    const envs = (template.settings ?? []).map(({ env }) => env);
    expect(envs).not.toContain("GAMESRV_PING_PORT");
    expect(envs).not.toContain("OPSCREW_GAME_ROOT");
    expect(envs).not.toContain("TERRARIA_SERVER_PASSWORD");
    expect(template.secrets).toEqual([
      expect.objectContaining({
        key: "server-password",
        env: "TERRARIA_SERVER_PASSWORD",
        source: "user",
      }),
      expect.objectContaining({
        key: "agent-token",
        env: "GAMESRV_AGENT_TOKEN",
        source: "agent",
        module: "gamesrv",
      }),
    ]);
  });

  it("publishes TCP 7777 only, attaches the console, and works with OpsCrew 0.2.17", () => {
    const { template, files, sampleInputs } = entry;
    expect(template.ports).toEqual([
      { port: 7777, protocol: "tcp", purpose: "Game traffic from players." },
    ]);
    expect(template.extensions?.gamesrv).toEqual({
      gameId: "terraria",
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

    for (const coreVersion of ["0.2.17", NEXT_CORE] as const) {
      const result = generate(template, files, sampleInputs, {
        commit: "0".repeat(40),
        coreVersion,
      });
      if (!result.ok) throw new Error(JSON.stringify(result.problems));
      expect(result.generation.blockers).toEqual([]);
      const app = declaredApp(result.generation.declared);
      expect(app.app.capAdd).toEqual(["CHOWN", "SETUID", "SETGID"]);
      expect(app.game).toEqual({ console: "attach" });
      expect(app.app.env).toContainEqual({ name: "TERRARIA_SERVER_PASSWORD", secret: true });
      expect(coreCheck(result.generation.declared, coreVersion)).toEqual({ ok: true });
      expect(result.generation.agentSecrets).toEqual([
        { env: "GAMESRV_AGENT_TOKEN", module: "gamesrv" },
      ]);
      // No generated file ever holds a password value.
      for (const content of Object.values(result.generation.files)) {
        expect(content).not.toMatch(/TERRARIA_SERVER_PASSWORD\s*=\s*\S+/);
      }
    }
  });

  it("carries the docker-native game agent's build byte for byte", () => {
    const agent = entry.files["opscrew-game-agent.mjs"] ?? "";
    expect(createHash("sha256").update(agent).digest("hex")).toBe(NATIVE_AGENT_SHA256);
  });
});

// Run as a normal user: these cover what comes after the script has left root.
describe.skipIf(!SH || process.getuid?.() === 0)(`${ID}'s entrypoint`, { timeout: 15_000 }, () => {
  const root = join(tmp, "root");
  const posix = root
    .replaceAll("\\", "/")
    .replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`);
  const config = join(root, "data/serverconfig.txt");
  const token =
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion
    'echo "token ${GAMESRV_AGENT_TOKEN-UNSET}${TERRARIA_SERVER_PASSWORD+ and password}"';
  const PASSWORD = "fixture-join-password";

  const run = (args: string[] = [], env: Record<string, string> = {}, input = "say hi\n") =>
    spawnSync(SH as string, [`${posix}/entry.sh`, ...args], {
      env: {
        ...process.env,
        OPSCREW_GAME_ROOT: posix,
        GAMESRV_AGENT_TOKEN: "placeholder",
        TERRARIA_SERVER_PASSWORD: PASSWORD,
        ...env,
      },
      input,
      encoding: "utf8",
    });

  beforeAll(() => {
    for (const dir of ["tmp", "data", "opt/terraria", "opt/opscrew-game-agent"]) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    writeFileSync(join(root, "entry.sh"), entry.files["opscrew-game-entrypoint.sh"] ?? "");
    const script = (path: string, body: string) => {
      writeFileSync(join(root, path), `#!/bin/sh\n${body}\n`);
      chmodSync(join(root, path), 0o755);
    };
    script(
      "opt/terraria/TerrariaServer.bin.x86_64",
      [
        token,
        'echo "in $(pwd)"',
        'echo "args $*"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion
        'echo "iomap ${MONO_IOMAP-UNSET}"',
        'if [ -f "$2" ]; then echo "mode $(stat -c %a "$2" 2>/dev/null || true)"; cat "$2"; fi',
        'IFS= read -r line && echo "stdin:$line"',
        "exit 7",
      ].join("\n"),
    );
    script("opt/opscrew-game-agent/node", `${token}\necho "args $*"`);
  });

  beforeEach(() => {
    rmSync(join(root, "data"), { recursive: true, force: true });
    rmSync(join(root, "tmp"), { recursive: true, force: true });
    mkdirSync(join(root, "data"), { recursive: true });
    mkdirSync(join(root, "tmp"), { recursive: true });
  });

  it("gives the agent's token to the agent's own command only, and the password to none", () => {
    const node = `${posix}/opt/opscrew-game-agent/node`;
    const agent = `${posix}/opt/opscrew-game-agent/opscrew-game-agent.mjs`;
    expect(run([node, agent]).stdout).toBe(`token placeholder\nargs ${agent}\n`);
    expect(run([node, "-e", "1"]).stdout).toBe("token UNSET\nargs -e 1\n");
    expect(existsSync(config)).toBe(false);
  });

  it("starts the game with a new settings file, banlist, console, and its own exit code", () => {
    const game = run([], {
      WORLD_NAME: "Copper Coast",
      WORLD_SIZE: "3",
      WORLD_DIFFICULTY: "1",
      MAX_PLAYERS: "16",
      MOTD: "Welcome, friends!",
    });
    expect(game.stderr).toBe("");
    expect(game.stdout).toContain("token UNSET\n");
    expect(game.stdout).toMatch(/^in .*\/opt\/terraria$/m);
    expect(game.stdout).toContain("iomap all\n");
    expect(game.stdout).toContain(`args -config ${posix}/tmp/opscrew-serverconfig.txt -noupnp\n`);
    // The settings copy holds the join password privately, and is removed on exit.
    expect(game.stdout.match(/^password=.*$/gm)).toEqual([`password=${PASSWORD}`]);
    if (process.platform !== "win32") {
      expect(game.stdout).toContain("mode 600\n");
    }
    expect(game.stdout).toContain("stdin:say hi\n");
    expect(game.status).toBe(7);
    expect(existsSync(join(root, "tmp/opscrew-serverconfig.txt"))).toBe(false);
    expect(existsSync(join(root, "tmp/opscrew-console.in"))).toBe(false);
    expect(existsSync(join(root, "data/banlist.txt"))).toBe(true);
    expect(readFileSync(config, "utf8").split("\n")).toEqual(
      expect.arrayContaining([
        `world=${posix}/data/Worlds/world.wld`,
        "worldname=Copper Coast",
        "autocreate=3",
        "difficulty=1",
        "maxplayers=16",
        "motd=Welcome, friends!",
        "port=7777",
        "upnp=0",
        "password=",
        `banlist=${posix}/data/banlist.txt`,
      ]),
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
    const game = run([], { TERRARIA_SERVER_PASSWORD: "" });
    expect(game.stdout).toContain(`-config ${posix}/data/serverconfig.txt -noupnp`);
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
    const game = run([], { TERRARIA_SERVER_PASSWORD: password });
    expect(game.status).toBe(1);
    expect(game.stdout).toBe("");
    expect(game.stderr).toContain("(TERRARIA_SERVER_PASSWORD)");
    expect(game.stderr).toContain(reason);
  });

  it.each([
    [{ WORLD_SIZE: "4" }, "WORLD_SIZE"],
    [{ WORLD_DIFFICULTY: "9" }, "WORLD_DIFFICULTY"],
    [{ MAX_PLAYERS: "0" }, "MAX_PLAYERS"],
    [{ MAX_PLAYERS: "256" }, "MAX_PLAYERS"],
    [{ MAX_PLAYERS: "1000" }, "MAX_PLAYERS"],
    [{ MAX_PLAYERS: "99999999999999999999" }, "MAX_PLAYERS"],
    [{ MAX_PLAYERS: "abc" }, "MAX_PLAYERS"],
    [{ WORLD_NAME: "bad\npassword=oops" }, "WORLD_NAME"],
    [{ MOTD: "bad\r\npassword=oops" }, "MOTD"],
  ])("refuses invalid first-start setting %j", (env, name) => {
    const game = run([], env);
    expect(game.status).toBe(1);
    expect(game.stderr).toContain(name);
    expect(existsSync(config)).toBe(false);
  });

  it("never writes the settings file again", () => {
    writeFileSync(config, "motd=mine\n");
    run([], { WORLD_SIZE: "1", MAX_PLAYERS: "4", MOTD: "ignored" });
    expect(readFileSync(config, "utf8")).toBe("motd=mine\n");
  });

  it("refuses to start when a legacy LinuxGSM world or config exists without serverconfig.txt", () => {
    mkdirSync(join(root, "data/.local/share/Terraria/Worlds"), { recursive: true });
    writeFileSync(join(root, "data/.local/share/Terraria/Worlds/old.wld"), "legacy");
    const game = run();
    expect(game.status).toBe(1);
    expect(game.stderr).toContain("existing world");
    expect(existsSync(config)).toBe(false);
  });

  it("refuses to start when LinuxGSM serverfiles/terrariaserver.txt exists without serverconfig.txt", () => {
    mkdirSync(join(root, "data/serverfiles"), { recursive: true });
    writeFileSync(join(root, "data/serverfiles/terrariaserver.txt"), "port=7777\n");
    const game = run();
    expect(game.status).toBe(1);
    expect(game.stderr).toContain("serverfiles");
    expect(existsSync(config)).toBe(false);
  });

  it("refuses to start when /data/Worlds has an existing differently-named .wld without serverconfig.txt", () => {
    mkdirSync(join(root, "data/Worlds"), { recursive: true });
    writeFileSync(join(root, "data/Worlds/custom.wld"), "existing");
    const game = run();
    expect(game.status).toBe(1);
    expect(game.stderr).toContain("existing world");
    expect(existsSync(config)).toBe(false);
  });

  it("starts cleanly when /data/Worlds/world.wld already exists alongside serverconfig.txt", () => {
    mkdirSync(join(root, "data/Worlds"), { recursive: true });
    writeFileSync(join(root, "data/Worlds/world.wld"), "existing");
    writeFileSync(config, `world=${posix}/data/Worlds/world.wld\npassword=\n`);
    const game = run();
    expect(game.status).toBe(7);
    expect(readFileSync(join(root, "data/Worlds/world.wld"), "utf8")).toBe("existing");
  });

  it.skipIf(process.platform === "win32")(
    "sends exit on SIGTERM so the server saves its world before stopping",
    async () => {
      writeFileSync(
        join(root, "opt/terraria/TerrariaServer.bin.x86_64"),
        [
          "#!/bin/sh",
          "echo READY",
          "while IFS= read -r cmd; do",
          '  echo "cmd:$cmd"',
          '  if [ "$cmd" = "exit" ]; then echo "Saving before exit..."; exit 0; fi',
          "done",
          "exit 9",
        ].join("\n"),
      );
      chmodSync(join(root, "opt/terraria/TerrariaServer.bin.x86_64"), 0o755);

      const child = spawn(SH as string, [`${posix}/entry.sh`], {
        env: {
          ...process.env,
          OPSCREW_GAME_ROOT: posix,
          TERRARIA_SERVER_PASSWORD: PASSWORD,
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
        if (out.includes("READY\n")) child.kill("SIGTERM");
      });
      const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
      expect(code).toBe(0);
      expect(out).toContain("cmd:exit\n");
      expect(out).toContain("Saving before exit...\n");
    },
  );
});
