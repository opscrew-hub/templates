import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The start steps that give Rust, ARK and Palworld a password. Project Zomboid's and Valheim's have
// tests of their own.

const SH =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
    ? "C:\\Program Files\\Git\\bin\\sh.exe"
    : "sh";
const PASSWORD = "fixture-admin-password";
const NEXT_PASSWORD = "fixture-next-password";

const GAMES = {
  rust: { env: "RUST_RCON_PASSWORD", server: "rustserver" },
  ark: { env: "ARK_ADMIN_PASSWORD", server: "arkserver" },
  pw: { env: "PW_ADMIN_PASSWORD", server: "pwserver" },
} as const;
type Game = keyof typeof GAMES;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const posix = (path: string) => path.replaceAll("\\", "/");

function write(root: string, path: string, text: string | Buffer, mode = 0o644): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
  chmodSync(join(root, path), mode);
}

function container(): string {
  const root = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "start-step-"));
  roots.push(root);
  mkdirSync(join(root, "data"));
  // The Node.js binary the image carries for the game agent.
  write(
    root,
    "opt/opscrew-game-agent/node",
    `#!/bin/sh\nexec "${posix(process.execPath)}" "$@"\n`,
    0o755,
  );
  write(
    root,
    "usr/local/bin/opscrew-game-entrypoint.sh",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR+set}`, in a script.
    '#!/bin/sh\necho "shared [$*] token=[${GAMESRV_AGENT_TOKEN+set}]"\n',
    0o755,
  );
  // The game: its arguments, one a line, and the variables with a password in them.
  write(
    root,
    "game",
    `#!/bin/sh\nprintf '<%s>\\n' "$@"\nenv | grep -e '^[A-Z_]*PASSWORD=' -e '${PASSWORD}'\nexit 0\n`,
    0o755,
  );
  return root;
}

function run(game: Game, root: string, args: string[], password: string) {
  const { env, server } = GAMES[game];
  const script = fileURLToPath(new URL(`./${game}.sh`, import.meta.url));
  const result = spawnSync(SH, [posix(script), ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      OPSCREW_GAME_ROOT: posix(root),
      LGSM_SERVERFILES: "/data/serverfiles",
      GAMESERVER: server,
      GAMESRV_AGENT_TOKEN: "fixture-agent-token",
      [env]: password,
    },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}
/** The game's start, as LinuxGSM's `preexecutable` runs it. */
const launch = (game: Game, root: string, args: string[] = [], password = PASSWORD) =>
  run(game, root, ["--launch-game", `${posix(root)}/game`, ...args], password);

const all = Object.keys(GAMES) as Game[];

describe("the start steps with a password", { timeout: 60_000 }, () => {
  it.each(all)("hand over to the shared entrypoint, without the agent's token (%s)", (game) => {
    const started = run(game, container(), [], PASSWORD);
    expect(started.status).toBe(0);
    expect(started.output).toContain(GAMES[game].env);
    expect(started.output).toMatch(/\nshared \[\] token=\[\]\n$/);
    expect(started.output).not.toContain(PASSWORD);
    // A LinuxGSM command needs no password.
    expect(run(game, container(), ["update"], "").output).toBe("shared [update] token=[]\n");
  });

  it.each(all)("stop the start when LinuxGSM's config replaces them (%s)", (game) => {
    const root = container();
    const { server } = GAMES[game];
    write(root, `data/config-lgsm/${server}/${server}.cfg`, 'preexecutable="nice"\n');
    const started = run(game, root, [], PASSWORD);
    expect(started.status).toBe(1);
    expect(started.output).toContain(
      `/data/config-lgsm/${server}/${server}.cfg sets preexecutable`,
    );
    expect(started.output).not.toContain("shared");
  });

  it.each(
    all.flatMap((game) =>
      [
        ["", "isn't set"],
        ["a".repeat(11), "is shorter than 12 characters"],
        ["fixture admin password", "has a character other than"],
        ["fixture-admin-password?x=1", "has a character other than"],
        ["-fixture-admin-password", "begins with '-'"],
      ].map(([password, reason]) => [game, password, reason] as [Game, string, string]),
    ),
  )("stop the start without a usable one (%s, %j)", (game, password, reason) => {
    const root = container();
    for (const started of [run(game, root, [], password), launch(game, root, [], password)]) {
      expect(started.status).toBe(1);
      expect(started.output).toContain(`(${GAMES[game].env})`);
      expect(started.output).toContain(reason);
      expect(started.output).not.toMatch(/shared|</);
      if (password !== "") expect(started.output).not.toContain(password);
    }
  });
});

describe("a password OpsCrew's console can't use", { timeout: 60_000 }, () => {
  const NOTE = "console commands don't reach the game";

  it.each(
    all.flatMap((game) =>
      [PASSWORD, "a".repeat(23), "a".repeat(129), `${"a".repeat(24)}-`].map(
        (password) => [game, password] as [Game, string],
      ),
    ),
  )("starts the game, and the log says it once (%s, %j)", (game, password) => {
    const root = container();
    const started = run(game, root, [], password);
    expect(started.status).toBe(0);
    expect(started.output.split(NOTE)).toHaveLength(2);
    expect(started.output).toContain(`opscrew rotate app:${GAMES[game].env}`);
    expect(started.output).toMatch(/\nshared \[\]/);
    expect(started.output).not.toContain(password);
    expect(launch(game, root, [], password).output).not.toContain(NOTE);
  });

  it.each(all)("isn't one of 24 to 128 letters and digits (%s)", (game) => {
    for (const password of ["aB3".repeat(8), "a".repeat(128)]) {
      const started = run(game, container(), [], password);
      expect(started.status).toBe(0);
      expect(started.output).not.toContain(NOTE);
    }
  });
});

const STEPS = fileURLToPath(new URL("./", import.meta.url));
const launching = readdirSync(STEPS).filter(
  (name) =>
    name.endsWith(".sh") && readFileSync(join(STEPS, name), "utf8").includes("= --launch-game ]"),
);

describe("every start step that starts the game", { timeout: 60_000 }, () => {
  it.each(launching)("starts it without the agent's variable (%s)", (name) => {
    const { status, stdout } = spawnSync(
      SH,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR+set}`, in a script.
      [`${posix(STEPS)}${name}`, "--launch-game", SH, "-c", 'echo "[${GAMESRV_AGENT_TOKEN+set}]"'],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          OPSCREW_GAME_ROOT: posix(container()),
          GAMESRV_AGENT_TOKEN: "fixture-agent-token",
          PZ_ADMIN_PASSWORD: PASSWORD,
          VH_SERVER_PASSWORD: PASSWORD,
          ...Object.fromEntries(all.map((game) => [GAMES[game].env, PASSWORD])),
        },
      },
    );
    expect(status).toBe(0);
    expect(stdout).toMatch(/^\[\]$/m);
  });
});

describe("Rust's RCON password", { timeout: 60_000 }, () => {
  const SETTING = "fixture-other-password";
  const options = (password: string) => [
    "+server.hostname",
    "My server",
    "+rcon.password",
    password,
    "+server.tags",
  ];
  const given = (...others: string[]) =>
    [...others, "+rcon.port", "28016", "+rcon.web", "1", "+rcon.password", PASSWORD]
      .map((argument) => `<${argument}>\n`)
      .join("");
  const GIVEN = given("+server.hostname", "My server", "+server.tags");
  const config = (root: string, line: string) =>
    write(root, "data/config-lgsm/rustserver/_default.cfg", `port="28015"\n${line}\n`);

  it("is the project's, whatever LinuxGSM's config gives, and not a variable", () => {
    const root = container();
    config(root, `rconpassword="${SETTING}"`);
    for (const configured of [SETTING, "owners", "", "NOT SET"]) {
      expect(launch("rust", root, options(configured))).toEqual({ status: 0, output: GIVEN });
    }
    expect(launch("rust", root).output).toBe(given());
  });

  it("comes with the port and the kind of console OpsCrew uses", () => {
    const args = ["+rcon.port", "1", "+rcon.web", "0", "+rcon.ip", "0.0.0.0", "+rcon.password"];
    expect(launch("rust", container(), args).output).toBe(given("+rcon.ip", "0.0.0.0"));
  });

  it("takes the place of the options Rust reads after a `-` too", () => {
    const args = ["-rcon.port", "1", "-batchmode", "-rcon.web", "0", "-rcon.password", "owners"];
    expect(launch("rust", container(), [...args, "-rcon.ip", "0.0.0.0"]).output).toBe(
      given("-batchmode", "-rcon.ip", "0.0.0.0"),
    );
  });

  it("is random in LinuxGSM's own setting, whatever the owner set", () => {
    const folder = "data/config-lgsm/rustserver";
    // What LinuxGSM's scripts read, in their order, as shell code, each time they run.
    const read = (root: string) => {
      const files = ["_default", "common", "secrets-common", "rustserver", "secrets-rustserver"];
      const script = files.map((name) => `if [ -f ./${name}.cfg ]; then . ./${name}.cfg; fi`);
      return spawnSync(SH, ["-c", [...script, 'printf %s "$rconpassword"'].join("\n")], {
        cwd: join(root, folder),
        encoding: "utf8",
        env: { ...process.env, configdirserver: "." },
      }).stdout;
    };
    const random = /^not-used-[0-9a-f]{32}$/;
    const root = container();
    // Also when the start is refused.
    expect(run("rust", root, [], "").status).toBe(1);
    expect(read(root)).toMatch(random);
    expect(run("rust", root, [], PASSWORD).status).toBe(0);
    expect(readFileSync(join(root, folder, "secrets-rustserver.cfg"), "utf8")).toMatch(
      /^# The RCON password is .*\nrconpassword=.*\n$/,
    );
    config(root, `rconpassword="${SETTING}"`);
    const value = read(root);
    expect(value).toMatch(random);
    expect(launch("rust", root, options(value)).output).toBe(GIVEN);

    write(root, `${folder}/rustserver.cfg`, 'rconpassword="owners"\n');
    expect(read(root)).toMatch(random);

    // The lines of the version before go, and the owner's stay.
    const secrets = `${folder}/secrets-rustserver.cfg`;
    const now = readFileSync(join(root, secrets), "utf8");
    write(
      root,
      secrets,
      `# mine\n# The RCON password is the project's secret RUST_RCON_PASSWORD, unless you set one in these files.\ncase \${rconpassword:-} in "" | "x") rconpassword="not-used-1" ;; esac\n`,
    );
    run("rust", root, [], PASSWORD);
    expect(readFileSync(join(root, secrets), "utf8")).toBe(`# mine\n${now}`);
    run("rust", root, [], PASSWORD);
    expect(readFileSync(join(root, secrets), "utf8")).toBe(`# mine\n${now}`);
  });
});

/** The line without which ARK puts its own defaults in place of the file. */
const VERSION = "[/Script/ShooterGame.ShooterGameUserSettings]\nVersion=5\n";

const FILES = {
  ark: {
    path: "data/serverfiles/ShooterGame/Saved/Config/LinuxServer/GameUserSettings.ini",
    created: (password: string) =>
      `[ServerSettings]\nServerAdminPassword=${password}\nRCONEnabled=True\nRCONPort=27020\n\n${VERSION}`,
    without: `[ServerSettings]\nXPMultiplier=2\n\n[SessionSettings]\nSessionName=ARK é\n${VERSION}`,
    // Other ways an owner may write them.
    others: (password: string) => [
      [
        `\u00EF\u00BB\u00BF[ServerSettings]\nRCONEnabled=False\nServerAdminPassword=owners\nRCONPort=1\n${VERSION}`,
        `\u00EF\u00BB\u00BF[ServerSettings]\nRCONEnabled=True\nServerAdminPassword=${password}\nRCONPort=27020\n${VERSION}`,
      ],
      [
        `[serversettings]\nserveradminpassword = owners\n${VERSION}`,
        `[serversettings]\nRCONEnabled=True\nRCONPort=27020\nServerAdminPassword=${password}\n${VERSION}`,
      ],
    ],
    with: (password: string) =>
      `[ServerSettings]\nServerAdminPassword=${password}\nRCONEnabled=True\nRCONPort=27020\nXPMultiplier=2\n\n[SessionSettings]\nSessionName=ARK é\n${VERSION}`,
  },
  pw: {
    path: "data/serverfiles/Pal/Saved/Config/LinuxServer/PalWorldSettings.ini",
    created: (password: string) =>
      `[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(AdminPassword="${password}",RCONEnabled=True,RCONPort=25575)\n`,
    without:
      '[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(ServerName="Pal é, AdminPassword=x",Platforms=(Steam,Mac),Port=8211)\n',
    others: (password: string) => [
      [
        '\u00EF\u00BB\u00BFOptionSettings=(AdminPassword="owners",RCONEnabled=False,RCONPort=1,Port=8211)\n',
        `\u00EF\u00BB\u00BFOptionSettings=(AdminPassword="${password}",RCONEnabled=True,RCONPort=25575,Port=8211)\n`,
      ],
      [
        '[/Script/Pal.PalGameWorldSettings]\noptionsettings=(Port=8211, adminpassword = "owners")\n',
        `[/Script/Pal.PalGameWorldSettings]\noptionsettings=(RCONEnabled=True,RCONPort=25575,Port=8211, AdminPassword="${password}")\n`,
      ],
    ],
    with: (password: string) =>
      `[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(AdminPassword="${password}",RCONEnabled=True,RCONPort=25575,ServerName="Pal é, AdminPassword=x",Platforms=(Steam,Mac),Port=8211)\n`,
  },
};

describe.each(["ark", "pw"] as const)("the admin password in %s's settings", (game) => {
  const file = FILES[game];
  const read = (root: string) => readFileSync(join(root, file.path), "utf8");

  it("is written with RCON's settings, and the game starts", { timeout: 60_000 }, () => {
    const root = container();
    write(root, file.path, file.without, 0o600);
    expect(launch(game, root, ["-port=1", "two words"])).toEqual({
      status: 0,
      output: "<-port=1>\n<two words>\n",
    });
    expect(read(root)).toBe(file.with(PASSWORD));
    if (process.platform !== "win32") {
      expect(statSync(join(root, file.path)).mode & 0o777).toBe(0o600);
    }
  });

  it("follows the project's, also over one the owner set", { timeout: 60_000 }, () => {
    const root = container();
    write(root, file.path, file.with("owners"));
    launch(game, root);
    expect(read(root)).toBe(file.with(PASSWORD));
    const before = statSync(join(root, file.path)).mtimeMs;
    launch(game, root);
    expect(statSync(join(root, file.path)).mtimeMs).toBe(before);
    launch(game, root, [], NEXT_PASSWORD);
    expect(read(root)).toBe(file.with(NEXT_PASSWORD));
  });

  it.each(file.others(PASSWORD))(
    "replaces the owner's in %j",
    { timeout: 60_000 },
    (text, after) => {
      const root = container();
      write(root, file.path, Buffer.from(text ?? "", "latin1"));
      expect(launch(game, root).output).toBe("<>\n");
      expect(readFileSync(join(root, file.path), "latin1")).toBe(after);
    },
  );

  it("is written into a file that isn't there yet", { timeout: 60_000 }, () => {
    const root = container();
    expect(launch(game, root).status).toBe(0);
    expect(read(root)).toBe(file.created(PASSWORD));
  });

  it("keeps UTF-16 and Windows' line ends", { timeout: 60_000 }, () => {
    const root = container();
    const utf16 = (text: string) =>
      Buffer.from(`\uFEFF${text.replaceAll("\n", "\r\n")}`, "utf16le");
    write(root, file.path, utf16(file.without));
    expect(launch(game, root).status).toBe(0);
    expect(readFileSync(join(root, file.path))).toEqual(utf16(file.with(PASSWORD)));
  });

  it("leaves no hash of an earlier version's behind", { timeout: 60_000 }, () => {
    const mark = "data/.opscrew-admin-password";
    const root = container();
    write(root, mark, "fixture\n", 0o600);
    write(root, `${mark}.owners`, "fixture\n");
    expect(launch(game, root).status).toBe(0);
    expect(existsSync(join(root, mark))).toBe(false);
    expect(existsSync(join(root, `${mark}.owners`))).toBe(true);
    // Only a file of that name.
    mkdirSync(join(root, mark));
    expect(launch(game, root).output).toBe("<>\n");
    expect(existsSync(join(root, mark))).toBe(true);
  });

  it("stops the game's start when it can't be written", { timeout: 60_000 }, () => {
    const root = container();
    mkdirSync(join(root, file.path), { recursive: true });
    const started = launch(game, root);
    expect(started.status).toBe(1);
    expect(started.output).toMatch(/^OpsCrew: the server doesn't start without an admin password/);
    expect(started.output).not.toContain(PASSWORD);
    expect(started.output).not.toContain("<");
  });

  it.skipIf(process.platform === "win32")(
    "isn't written through a link",
    { timeout: 60_000 },
    () => {
      const root = container();
      write(root, "elsewhere", file.without);
      mkdirSync(dirname(join(root, file.path)), { recursive: true });
      symlinkSync(join(root, "elsewhere"), join(root, file.path));
      expect(launch(game, root).status).toBe(1);
      expect(readFileSync(join(root, "elsewhere"), "utf8")).toBe(file.without);
    },
  );
});

describe("ARK's settings, as the game reads them", { timeout: 60_000 }, () => {
  const { path } = FILES.ark;
  const started = (text: string) => {
    const root = container();
    write(root, path, text);
    const game = launch("ark", root);
    expect(game.status).toBe(0);
    return readFileSync(join(root, path), "utf8");
  };
  const mine = `ServerAdminPassword=${PASSWORD}\nRCONEnabled=True\nRCONPort=27020\n`;

  it.each(["[ServerSettings] ; mine", "  [ServerSettings]"])("begin no section with %j", (name) => {
    const text = `${name}\nServerAdminPassword=owners\n${VERSION}`;
    expect(started(text)).toBe(`${text}\n[ServerSettings]\n${mine}`);
  });

  it("have each setting once", () => {
    expect(
      started(
        `[ServerSettings]\nServerAdminPassword=one\n${VERSION}[ServerSettings]\nServerAdminPassword=two\nRCONPort=1\n`,
      ),
    ).toBe(
      `[ServerSettings]\nRCONEnabled=True\nServerAdminPassword=${PASSWORD}\n${VERSION}[ServerSettings]\nRCONPort=27020\n`,
    );
  });

  it("get the game's version line when they have none, so the game keeps them", () => {
    expect(started("[ServerSettings]\nXPMultiplier=2\n")).toBe(
      `[ServerSettings]\n${mine}XPMultiplier=2\n\n${VERSION}`,
    );
    // Another section's line isn't the game's.
    expect(started("[Other]\nVersion=5\n")).toContain(VERSION);
  });
});
