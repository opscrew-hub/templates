import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** Bedrock's start step, which the generator puts in the Bedrock template before the shared one. */
const SCRIPT = fileURLToPath(new URL("./mcb.sh", import.meta.url));
const SH =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\sh.exe")
    ? "C:\\Program Files\\Git\\bin\\sh.exe"
    : "sh";

/** As LinuxGSM installs it: without the line the step adds. */
const INSTALLED = "server-name=Test\nserver-port=19132\nserver-portv6=19133\n";
const PROPERTIES = "data/serverfiles/server.properties";
const LOOKUP = "app/lgsm/tmp/publicip.json";
/** The file as LinuxGSM's info_game.sh writes it. */
const found = (ip: string) =>
  `{"ip":"${ip}","country":"X","countryCode":"X","apiurl":"http://ip-api.com/json"}\n`;

let root = "";
const read = (path: string) => readFileSync(join(root, path), "utf8");
const write = (path: string, text: string) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
};
beforeEach(() => {
  root = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "opscrew-mcb-"));
  // The shared entrypoint logs its call and whether it has the game agent's token.
  write(
    "usr/local/bin/opscrew-game-entrypoint.sh",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR-word}`, in a script.
    '#!/bin/sh\necho "shared [$*] token=${GAMESRV_AGENT_TOKEN-unset}"\n',
  );
  chmodSync(join(root, "usr/local/bin/opscrew-game-entrypoint.sh"), 0o755);
  // The step's own wait before a line, which takes no time here. Git's shell on Windows finds its
  // own `sleep` first.
  write("bin/sleep", '#!/bin/sh\necho "slept $1"\n');
  chmodSync(join(root, "bin/sleep"), 0o755);
  write(PROPERTIES, INSTALLED);
  write(LOOKUP, found("9.9.9.9"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const PATH = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";

function start(...args: string[]) {
  return spawnSync(SH, [SCRIPT, ...args], {
    env: {
      ...process.env,
      OPSCREW_GAME_ROOT: root.replaceAll("\\", "/"),
      GAMESRV_AGENT_TOKEN: "worker-only",
      [PATH]: `${join(root, "bin")}${delimiter}${process.env[PATH]}`,
    },
    encoding: "utf8",
  });
}
function run(...args: string[]): string {
  const { status, stdout, stderr } = start(...args);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  return stdout;
}
/** The game's start, as LinuxGSM's tmux runs it; the stand-in game prints what it was given. */
const launch = () => run("--launch-game", "echo", "game", "started");
const properties = () => read(PROPERTIES);

// Each case starts a few shells, slow on Windows.
describe("Minecraft Bedrock's start step", { timeout: 60_000 }, () => {
  it("hands over to the shared entrypoint", () => {
    expect(run("update")).toBe("shared [update] token=unset\n");
    expect(existsSync(join(root, LOOKUP))).toBe(true);
    expect(run()).toBe("shared [] token=unset\n");
    expect(properties()).toBe(INSTALLED);
  });

  it("has LinuxGSM look the address up again whenever the container starts", () => {
    launch();
    run();
    expect(existsSync(join(root, LOOKUP))).toBe(false);
    // LinuxGSM's new answer: the server got another address.
    write(LOOKUP, found("1.1.1.1"));
    launch();
    expect(properties()).toBe(`${INSTALLED}server-public-ip=1.1.1.1\n`);
  });

  it("writes the address LinuxGSM looked up, then starts the game", () => {
    const log = launch();
    expect(log).toMatch(/OpsCrew: .*server-public-ip\)\ngame started\n$/);
    if (process.platform !== "win32") expect(log).toMatch(/^slept 1\nOpsCrew: /);
    expect(properties()).toBe(`${INSTALLED}server-public-ip=9.9.9.9\n`);
  });

  it("leaves the file alone at the next start, and follows a new address", () => {
    launch();
    const file = join(root, PROPERTIES);
    utimesSync(file, 1, 1);
    expect(launch()).toBe("game started\n");
    expect(statSync(file).mtimeMs).toBe(1000);
    write(LOOKUP, found("1.1.1.1"));
    launch();
    expect(properties()).toBe(`${INSTALLED}server-public-ip=1.1.1.1\n`);
  });

  it("follows IPv6 to IPv4, and doesn't replace IPv4 with IPv6", () => {
    write(LOOKUP, found("2606:4700:4700::1111"));
    launch();
    expect(properties()).toBe(`${INSTALLED}server-public-ip=2606:4700:4700::1111\n`);
    write(LOOKUP, found("9.9.9.9"));
    launch();
    write(LOOKUP, found("2606:4700:4700::1111"));
    expect(launch()).toBe("game started\n");
    expect(properties()).toBe(`${INSTALLED}server-public-ip=9.9.9.9\n`);
  });

  it("knows its own address when the start before it ended halfway", () => {
    // The mark is written first, with the new address beside the old one.
    write("data/.opscrew-public-ip", "8.8.8.8\n1.1.1.1\n");
    for (const address of ["8.8.8.8", "1.1.1.1"]) {
      write(PROPERTIES, `${INSTALLED}server-public-ip=${address}\n`);
      launch();
      expect(properties()).toBe(`${INSTALLED}server-public-ip=9.9.9.9\n`);
      expect(read("data/.opscrew-public-ip")).toBe("9.9.9.9\n");
      write("data/.opscrew-public-ip", "8.8.8.8\n1.1.1.1\n");
    }
  });

  it("keeps the owner's own values and lines", () => {
    const own = "server-ip=192.0.2.1\n# mine\nserver-public-ip=192.0.2.9\n";
    write(PROPERTIES, own);
    expect(launch()).toBe("game started\n");
    expect(properties()).toBe(own);
    // Also after the step wrote an address of its own once.
    write(PROPERTIES, INSTALLED);
    launch();
    write(PROPERTIES, own);
    launch();
    expect(properties()).toBe(own);
  });

  it.each([
    ["with blanks", "  server-public-ip = 192.0.2.9 \n"],
    ["above the step's", "server-public-ip=192.0.2.9\nserver-public-ip=1.1.1.1\n"],
    ["below the step's", "server-public-ip=1.1.1.1\nserver-public-ip=192.0.2.9\n"],
  ])("keeps the owner's own line %s", (_, lines) => {
    write("data/.opscrew-public-ip", "1.1.1.1\n");
    write(PROPERTIES, lines);
    expect(launch()).toBe("game started\n");
    expect(properties()).toBe(lines);
  });

  it("takes the place of its own and empty lines, blanks or not", () => {
    write("data/.opscrew-public-ip", "1.1.1.1\n");
    write(PROPERTIES, `server-public-ip = \n${INSTALLED} server-public-ip = 1.1.1.1 \n`);
    launch();
    expect(properties()).toBe(`${INSTALLED}server-public-ip=9.9.9.9\n`);
  });

  it("fills an empty line with a CRLF end, in a file without a newline at its end", () => {
    write(PROPERTIES, "server-public-ip=\r\nmax-players=5");
    launch();
    expect(properties()).toBe("max-players=5\nserver-public-ip=9.9.9.9\n");
  });

  it.each([
    ["no file", undefined],
    ["no address in it", found("null")],
    ["a host name", found("play.example.com")],
    ["two addresses", found("9.9.9.9 1.1.1.1")],
    ["an error page", "<html>"],
  ])("starts the game and says which line to set: %s", (_, lookup) => {
    if (lookup === undefined) rmSync(join(root, LOOKUP));
    else write(LOOKUP, lookup);
    const log = launch();
    expect(log).toContain("set server-public-ip in server.properties to the IP address");
    expect(log).toMatch(/game started\n$/);
    expect(properties()).toBe(INSTALLED);
  });

  it.each([
    ["fails", undefined],
    ["gives an address that isn't public", found("10.0.0.1")],
  ])("keeps the address it wrote, and says so, when a later lookup %s", (_, lookup) => {
    launch();
    const before = properties();
    if (lookup === undefined) rmSync(join(root, LOOKUP));
    else write(LOOKUP, lookup);
    expect(launch()).toMatch(/so the last one stays in server\.properties.*\ngame started\n$/);
    expect(properties()).toBe(before);
    // And renews it once the lookup answers again.
    write(LOOKUP, found("1.1.1.1"));
    launch();
    expect(properties()).toBe(`${INSTALLED}server-public-ip=1.1.1.1\n`);
  });

  // One start for all of them: each is a shell and an awk. The addresses are the first and the last
  // of a special range, or a wrong form.
  it("takes only a public address", { timeout: 120_000 }, () => {
    const refused = [
      ..."0.0.0.0 10.0.0.1 10.255.255.255 100.64.0.0 100.127.255.255 127.0.0.1".split(" "),
      ..."169.254.0.1 172.16.0.0 172.31.255.255 192.0.0.1 192.0.2.1 192.168.1.1".split(" "),
      ..."198.18.0.1 198.19.255.255 198.51.100.1 203.0.113.1 224.0.0.1 255.255.255.255".split(" "),
      ..."1.2.3 1.2.3.4.5 1.2.3.256 01.2.3.4 1.2.3.4: 1.2.3.x".split(" "),
      ...":: ::1 fe80::1 fc00::1 fd12::1 ff02::1 ::ffff:9.9.9.9 64:ff9b::909:909".split(" "),
      ..."2001:db8::1 2001:0db8::1 2001::1 2001:1ff::1 2002:a00:1::1 3fff:fff::1".split(" "),
      ..."2606:4700 2606::4700::1 2606:4700:::1 2606:1:2:3:4:5:6: 2606:1:2:3:4:5:6".split(" "),
      ..."2606:1:2:3:4:5:6:7:8 2606:1:2:3:4:5:6::8 2606:12345::1 2606:g::1".split(" "),
    ];
    for (const address of refused) {
      write(LOOKUP, found(address));
      launch();
      expect([address, properties()]).toEqual([address, INSTALLED]);
    }
    const taken = [
      ..."100.63.255.255 100.128.0.0 172.15.0.1 172.32.0.1 192.0.1.1 223.255.255.255".split(" "),
      ..."2001:200::1 2001:4860:4860::8888 2606:1:2:3:4:5:6:7 2606:4700:: 2A00:1450::1".split(" "),
    ];
    for (const address of taken) {
      write(PROPERTIES, INSTALLED);
      write(LOOKUP, found(address));
      launch();
      expect(properties()).toBe(`${INSTALLED}server-public-ip=${address}\n`);
    }
  });

  it.skipIf(process.platform === "win32")("keeps the file's mode, and refuses a link", () => {
    chmodSync(join(root, PROPERTIES), 0o640);
    launch();
    expect(statSync(join(root, PROPERTIES)).mode & 0o777).toBe(0o640);

    rmSync(join(root, PROPERTIES));
    write("elsewhere", INSTALLED);
    symlinkSync(join(root, "elsewhere"), join(root, PROPERTIES));
    expect(launch()).toMatch(/server\.properties is a link.*\ngame started\n$/);
    expect(read("elsewhere")).toBe(INSTALLED);
  });

  it("starts the game when there is no server.properties", () => {
    rmSync(join(root, PROPERTIES));
    expect(launch()).toBe("game started\n");
  });

  it("starts the game when it can't write", () => {
    // The mark's place is taken by a folder, so writing it fails.
    mkdirSync(join(root, "data/.opscrew-public-ip"));
    const { status, stdout } = start("--launch-game", "echo", "game", "started");
    expect(status).toBe(0);
    expect(stdout).toMatch(/couldn't complete server\.properties.*\ngame started\n$/);
  });

  it("starts the game with the line LinuxGSM builds, through the shell", () => {
    const game = `${root.replaceAll("\\", "/")}/data/serverfiles/bedrock_server`;
    write("data/serverfiles/bedrock_server", '#!/bin/sh\necho "game [$#] $OWNER"\n');
    chmodSync(game, 0o755);
    const line = (executable: string) =>
      // `"${preexecutable} ${executable} ${startparameters}"`, with no start parameters.
      spawnSync(SH, ["-c", `sh '${SCRIPT.replaceAll("\\", "/")}' --launch-game ${executable} `], {
        env: { ...process.env, OPSCREW_GAME_ROOT: root.replaceAll("\\", "/") },
        encoding: "utf8",
      }).stdout;
    expect(line(game)).toMatch(/\ngame \[0\] \n$/);
    expect(line(`OWNER='an owner' ${game}`)).toBe("game [0] an owner\n");
  });
});
