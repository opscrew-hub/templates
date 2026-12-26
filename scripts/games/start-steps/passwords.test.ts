import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
  const given = (password: string) =>
    ["+server.hostname", "My server", "+server.tags", "+rcon.password", password]
      .map((argument) => `<${argument}>\n`)
      .join("");
  const config = (root: string, line: string) =>
    write(root, "data/config-lgsm/rustserver/_default.cfg", `port="28015"\n${line}\n`);

  it("is the project's, in the option's place, and not a variable", () => {
    const root = container();
    config(root, `rconpassword="${SETTING}"`);
    expect(launch("rust", root, options(SETTING))).toEqual({
      status: 0,
      output: given(PASSWORD),
    });
    for (const none of ["", "NOT SET"]) {
      expect(launch("rust", root, options(none)).output).toBe(given(PASSWORD));
    }
    expect(launch("rust", root).output).toBe(`<+rcon.password>\n<${PASSWORD}>\n`);
  });

  it("is the owner's when LinuxGSM's config sets one", () => {
    const root = container();
    config(root, `rconpassword="${SETTING}" # a note`);
    const at = Date.now();
    const started = launch("rust", root, options("owners"));
    expect(started.output).toBe(
      `OpsCrew: the RCON password is the one set in LinuxGSM's config\n${given("owners")}`,
    );
    // LinuxGSM starts the console log just after the game, so the line waits for it.
    expect(Date.now() - at).toBeGreaterThanOrEqual(1_000);
  });

  it("is random in LinuxGSM's own setting, unless the owner set one", () => {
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
      /^# The RCON password is .*\ncase .*\n$/,
    );
    config(root, `rconpassword="${SETTING}"`);
    const value = read(root);
    expect(value).toMatch(random);
    expect(launch("rust", root, options(value)).output).toBe(given(PASSWORD));

    write(root, `${folder}/rustserver.cfg`, 'rconpassword=""\n');
    expect(read(root)).toMatch(random);
    write(root, `${folder}/rustserver.cfg`, 'rconpassword="owners"\n');
    expect(read(root)).toBe("owners");
  });

  it("is the project's when _default.cfg can't tell", () => {
    expect(launch("rust", container(), options(SETTING)).output).toBe(given(PASSWORD));
  });
});

/** The line without which ARK puts its own defaults in place of the file. */
const VERSION = "[/Script/ShooterGame.ShooterGameUserSettings]\nVersion=5\n";

const FILES = {
  ark: {
    path: "data/serverfiles/ShooterGame/Saved/Config/LinuxServer/GameUserSettings.ini",
    created: (password: string) =>
      `[ServerSettings]\nServerAdminPassword=${password}\n\n${VERSION}`,
    without: `[ServerSettings]\nRCONPort=27020\n\n[SessionSettings]\nSessionName=ARK é\n${VERSION}`,
    empty: `[ServerSettings]\nServerAdminPassword=\nRCONPort=27020\n\n[SessionSettings]\nSessionName=ARK é\n${VERSION}`,
    // Other ways an owner may write it.
    others: [
      `\u00EF\u00BB\u00BF[ServerSettings]\nServerAdminPassword=owners\n${VERSION}`,
      `[serversettings]\nserveradminpassword = owners\n${VERSION}`,
      `[ServerSettings]\nRCONPort=27020\n${VERSION}[ServerSettings]\nServerAdminPassword=owners\n`,
    ],
    with: (password: string) =>
      `[ServerSettings]\nServerAdminPassword=${password}\nRCONPort=27020\n\n[SessionSettings]\nSessionName=ARK é\n${VERSION}`,
  },
  pw: {
    path: "data/serverfiles/Pal/Saved/Config/LinuxServer/PalWorldSettings.ini",
    created: (password: string) =>
      `[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(AdminPassword="${password}")\n`,
    without:
      '[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(ServerName="Pal é, AdminPassword=x",Platforms=(Steam,Mac),Port=8211)\n',
    empty:
      '[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(AdminPassword="",ServerName="Pal é, AdminPassword=x",Platforms=(Steam,Mac),Port=8211)\n',
    others: [
      '\u00EF\u00BB\u00BFOptionSettings=(AdminPassword="owners",Port=8211)\n',
      '[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(Port=8211, AdminPassword = "owners")\n',
      '[/Script/Pal.PalGameWorldSettings]\noptionsettings=(adminpassword="owners",Port=8211)\n',
    ],
    with: (password: string) =>
      `[/Script/Pal.PalGameWorldSettings]\nOptionSettings=(AdminPassword="${password}",ServerName="Pal é, AdminPassword=x",Platforms=(Steam,Mac),Port=8211)\n`,
  },
};

describe.each(["ark", "pw"] as const)("the admin password in %s's settings", (game) => {
  const file = FILES[game];
  const read = (root: string) => readFileSync(join(root, file.path), "utf8");
  const OWNERS = "OpsCrew: the admin password is the one set in the server's settings\n";

  it.each([
    ["has none", file.without],
    ["has an empty one", file.empty],
  ])("is written when the file %s, and the game starts", { timeout: 60_000 }, (_name, text) => {
    const root = container();
    write(root, file.path, text, 0o600);
    expect(launch(game, root, ["-port=1", "two words"])).toEqual({
      status: 0,
      output: "<-port=1>\n<two words>\n",
    });
    expect(read(root)).toBe(file.with(PASSWORD));
    if (process.platform !== "win32") {
      expect(statSync(join(root, file.path)).mode & 0o777).toBe(0o600);
    }
    // The mark that tells it from the owner's holds no password.
    expect(readFileSync(join(root, "data/.opscrew-admin-password"), "utf8")).toMatch(
      /^[0-9a-f]{64}\n$/,
    );
  });

  it("follows the project's, and stays when it is the owner's", { timeout: 60_000 }, () => {
    const root = container();
    write(root, file.path, file.without);
    launch(game, root);
    launch(game, root);
    expect(read(root)).toBe(file.with(PASSWORD));
    launch(game, root, [], NEXT_PASSWORD);
    expect(read(root)).toBe(file.with(NEXT_PASSWORD));

    write(root, file.path, file.with("owners"));
    expect(launch(game, root).output).toBe(`${OWNERS}<>\n`);
    expect(read(root)).toBe(file.with("owners"));
  });

  it.each(file.others)("is the owner's in %j", { timeout: 60_000 }, (text) => {
    const root = container();
    write(root, file.path, Buffer.from(text, "latin1"));
    expect(launch(game, root).output).toBe(`${OWNERS}<>\n`);
    expect(readFileSync(join(root, file.path), "latin1")).toBe(text);
  });

  it("follows the project's after a start that ended halfway", { timeout: 60_000 }, () => {
    const root = container();
    const mark = "data/.opscrew-admin-password";
    const hash = (text: string) => createHash("sha256").update(text).digest("hex");
    // The mark comes first, with both passwords; the settings still have the old one, or already
    // the new one.
    for (const password of [PASSWORD, NEXT_PASSWORD]) {
      write(root, mark, `${hash(NEXT_PASSWORD)}\n${hash(PASSWORD)}\n`);
      write(root, file.path, file.with(password));
      expect(launch(game, root, [], "fixture-third-password").output).toBe("<>\n");
      expect(read(root)).toBe(file.with("fixture-third-password"));
      expect(readFileSync(join(root, mark), "utf8")).toBe(`${hash("fixture-third-password")}\n`);
    }
  });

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

  it("stops the game's start when it can't be written and there is none", {
    timeout: 60_000,
  }, () => {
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

      write(root, "elsewhere", file.with("owners"));
      expect(launch(game, root)).toEqual({ status: 0, output: `${OWNERS}<>\n` });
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
  const mine = `ServerAdminPassword=${PASSWORD}\n`;

  it.each(["[ServerSettings] ; mine", "  [ServerSettings]"])("begin no section with %j", (name) => {
    const text = `${name}\nServerAdminPassword=owners\n${VERSION}`;
    expect(started(text)).toBe(`${text}\n[ServerSettings]\n${mine}`);
  });

  it("count the last of several passwords", () => {
    const two = (first: string, last: string) =>
      `[ServerSettings]\nServerAdminPassword=${first}\n${VERSION}[ServerSettings]\nServerAdminPassword=${last}\n`;
    expect(started(two("one", "owners"))).toBe(two("one", "owners"));
    expect(started(two("one", ""))).toBe(`[ServerSettings]\n${mine}${VERSION}[ServerSettings]\n`);
  });

  it("get the game's version line when they have none, so the game keeps them", () => {
    expect(started("[ServerSettings]\nRCONEnabled=True\n")).toBe(
      `[ServerSettings]\n${mine}RCONEnabled=True\n\n${VERSION}`,
    );
    expect(started("[ServerSettings]\nServerAdminPassword=owners\n")).toBe(
      `[ServerSettings]\nServerAdminPassword=owners\n\n${VERSION}`,
    );
    // Another section's line isn't the game's.
    expect(started("[Other]\nVersion=5\n")).toContain(VERSION);
  });
});
