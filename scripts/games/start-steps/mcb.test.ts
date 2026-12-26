import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  // The shared entrypoint logs its call and what LinuxGSM's settings and environment hold.
  write(
    "usr/local/bin/opscrew-game-entrypoint.sh",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own `${VAR-word}`, in a script.
    '#!/bin/sh\necho "shared [$*] $preexecutable token=${GAMESRV_AGENT_TOKEN-unset}"\n',
  );
  chmodSync(join(root, "usr/local/bin/opscrew-game-entrypoint.sh"), 0o755);
  write(PROPERTIES, INSTALLED);
  write(LOOKUP, found("203.0.113.7"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(...args: string[]): string {
  const { status, stdout, stderr } = spawnSync(SH, [SCRIPT, ...args], {
    env: {
      ...process.env,
      OPSCREW_GAME_ROOT: root.replaceAll("\\", "/"),
      GAMESRV_AGENT_TOKEN: "worker-only",
    },
    encoding: "utf8",
  });
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  return stdout;
}
/** The game's start, as LinuxGSM's tmux runs it; the stand-in game prints what it was given. */
const launch = () => run("--launch-game", "echo", "game", "started");
const properties = () => read(PROPERTIES);

describe("Minecraft Bedrock's start step", () => {
  it("has LinuxGSM start the game through it, then hands over", () => {
    const self = `${root.replaceAll("\\", "/")}/usr/local/bin/opscrew-game-start-step.sh`;
    expect(run("update")).toBe(`shared [update] ${self} --launch-game token=unset\n`);
    expect(existsSync(join(root, LOOKUP))).toBe(true);
    expect(run()).toBe(`shared [] ${self} --launch-game token=unset\n`);
    expect(properties()).toBe(INSTALLED);
  });

  it("has LinuxGSM look the address up again whenever the container starts", () => {
    launch();
    run();
    expect(existsSync(join(root, LOOKUP))).toBe(false);
    // LinuxGSM's new answer: the server got another address.
    write(LOOKUP, found("198.51.100.4"));
    launch();
    expect(properties()).toBe(`${INSTALLED}server-public-ip=198.51.100.4\n`);
  });

  it("writes the address LinuxGSM looked up, then starts the game", () => {
    expect(launch()).toMatch(/server-public-ip\)\ngame started\n$/);
    expect(properties()).toBe(`${INSTALLED}server-public-ip=203.0.113.7\n`);
  });

  it("leaves the file alone at the next start, and follows a new address", () => {
    launch();
    const file = join(root, PROPERTIES);
    utimesSync(file, 1, 1);
    expect(launch()).toBe("game started\n");
    expect(statSync(file).mtimeMs).toBe(1000);
    write(LOOKUP, found("2001:db8::7"));
    launch();
    expect(properties()).toBe(`${INSTALLED}server-public-ip=2001:db8::7\n`);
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

  it("fills an empty line with a CRLF end, in a file without a newline at its end", () => {
    write(PROPERTIES, "server-public-ip=\r\nmax-players=5");
    launch();
    expect(properties()).toBe("max-players=5\nserver-public-ip=203.0.113.7\n");
  });

  it.each([
    ["no file", undefined],
    ["no address in it", found("null")],
    ["a host name", found("play.example.com")],
    ["too many numbers", found("192.0.2.1.5")],
    ["an error page", "<html>"],
  ])("starts the game and says which line to set: %s", (_, lookup) => {
    if (lookup === undefined) rmSync(join(root, LOOKUP));
    else write(LOOKUP, lookup);
    const log = launch();
    expect(log).toContain("set server-public-ip in server.properties to the IP address");
    expect(log).toMatch(/game started\n$/);
    expect(properties()).toBe(INSTALLED);
  });

  it("keeps the address it wrote when a later lookup fails", () => {
    launch();
    const before = properties();
    rmSync(join(root, LOOKUP));
    expect(launch()).toBe("game started\n");
    expect(properties()).toBe(before);
  });

  it("starts the game when there is no server.properties", () => {
    rmSync(join(root, PROPERTIES));
    expect(launch()).toBe("game started\n");
  });
});
