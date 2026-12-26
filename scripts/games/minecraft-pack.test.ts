import { createHash } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { deflateRawSync } from "node:zlib";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = "../../templates/game-minecraft-modrinth/files/opscrew-minecraft-pack.mjs";
interface Options {
  data: string;
  pack?: string;
  version?: string;
  type?: string;
  minecraft?: string;
  fetch: (url: string) => Promise<Response>;
  log: (line: string) => void;
  pause: () => Promise<void>;
  /** Opens a file to write a download to. */
  open?: (path: string) => Writable;
}
const { install } = (await import(SCRIPT)) as { install: (o: Options) => Promise<string[]> };

const CDN = "https://cdn.modrinth.com/data/PROJECT1";
const sha512 = (bytes: Buffer | string) => createHash("sha512").update(bytes).digest("hex");
const tmp = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "opscrew-mc-pack-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A ZIP archive of `files`, every second one stored instead of packed. */
function zipOf(files: Record<string, string>, mode = 0o100644): Buffer {
  const bodies: Buffer[] = [];
  const entries: Buffer[] = [];
  let at = 0;
  for (const [i, [name, text]] of Object.entries(files).entries()) {
    const bytes = Buffer.from(text);
    const packed = i % 2 ? bytes : deflateRawSync(bytes);
    const path = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(i % 2 ? 0 : 8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(bytes.length, 24);
    entry.writeUInt16LE(path.length, 28);
    entry.writeUInt32LE((mode << 16) >>> 0, 38);
    entry.writeUInt32LE(at, 42);
    bodies.push(head, path, packed);
    entries.push(entry, path);
    at += 30 + path.length + packed.length;
  }
  const directory = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...bodies, directory, end]);
}

interface Mod {
  path: string;
  body: string;
  url?: string;
  hash?: string;
  size?: number;
  env?: { server: string };
}

/** A release of the pack, as Modrinth serves it. */
interface Release {
  mods?: Mod[];
  overrides?: Record<string, string>;
  dependencies?: Record<string, string>;
  /** What the version page says of the archive, when it isn't true. */
  archive?: { url?: string; hash?: string };
  project?: string;
  mode?: number;
}

const MODS: Mod[] = [
  { path: "mods/lithium.jar", body: "lithium 1" },
  { path: "mods/shaders.jar", body: "client only", env: { server: "unsupported" } },
];
const FABRIC = { minecraft: "1.21.1", "fabric-loader": "0.16.2" };

let data = "";
let run = 0;
let logs: string[] = [];
let asked: string[] = [];
let releases: Record<string, Release> = {};
/** Paths that fail, with how often. */
let failing: Record<string, number> = {};

beforeEach(() => {
  data = join(tmp, String(run++));
  mkdirSync(data);
  [logs, asked, releases, failing] = [[], [], { AAAAAAAA: {} }, {}];
});

const modUrl = ({ path, url }: Mod, id: string) => url ?? `${CDN}/${id}/${path}`;

async function modrinth(url: string): Promise<Response> {
  asked.push(url);
  const bad = Object.keys(failing).find((part) => url.includes(part));
  if (bad !== undefined && (failing[bad] ?? 0) > 0) {
    failing[bad] = (failing[bad] ?? 0) - 1;
    return new Response("later", { status: 503 });
  }
  if (url === "https://api.modrinth.com/v2/project/example-pack") {
    return Response.json({ id: "PROJECT1", project_type: "modpack" });
  }
  for (const [id, release] of Object.entries(releases)) {
    const mods = release.mods ?? MODS;
    const archive = zipOf(
      {
        "modrinth.index.json": JSON.stringify({
          formatVersion: 1,
          game: "minecraft",
          name: "Example",
          versionId: id,
          files: mods.map((mod) => ({
            path: mod.path,
            hashes: { sha512: mod.hash ?? sha512(mod.body) },
            downloads: [modUrl(mod, id)],
            fileSize: mod.size ?? mod.body.length,
            ...(mod.env && { env: mod.env }),
          })),
          dependencies: release.dependencies ?? FABRIC,
        }),
        ...(release.overrides ?? { "overrides/config/lithium.properties": "fast=true" }),
      },
      release.mode,
    );
    const archiveUrl = release.archive?.url ?? `${CDN}/${id}/pack.mrpack`;
    if (url === `https://api.modrinth.com/v2/version/${id}`) {
      return Response.json({
        project_id: release.project ?? "PROJECT1",
        files: [
          {
            filename: "pack.mrpack",
            primary: true,
            url: archiveUrl,
            size: archive.length,
            hashes: { sha512: release.archive?.hash ?? sha512(archive) },
          },
        ],
      });
    }
    if (url === archiveUrl) return new Response(new Uint8Array(archive));
    const mod = mods.find((each) => modUrl(each, id) === url);
    if (mod) return new Response(mod.body);
  }
  return new Response("", { status: 404 });
}

const start = (more: Partial<Options> = {}) =>
  install({
    data,
    pack: "example-pack",
    version: "AAAAAAAA",
    type: "FABRIC",
    minecraft: "1.21.1",
    fetch: modrinth,
    log: (line) => logs.push(line),
    pause: async () => {},
    ...more,
  });

/** Every file in the server's folder but the record and the kept downloads, with what it holds. */
function files(): Record<string, string> {
  const found = readdirSync(data, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== ".opscrew-pack.json")
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.startsWith(join(data, ".opscrew-pack")));
  return Object.fromEntries(
    found
      .map((path) => [
        path.slice(data.length + 1).replaceAll("\\", "/"),
        readFileSync(path, "utf8"),
      ])
      .sort(),
  );
}
function put(path: string, text: string) {
  mkdirSync(dirname(join(data, path)), { recursive: true });
  writeFileSync(join(data, path), text);
}
const INSTALLED = { "config/lithium.properties": "fast=true", "mods/lithium.jar": "lithium 1" };

describe("installing the pack", () => {
  it("places the server's mods and settings, and names the loader for the image", async () => {
    expect(await start()).toEqual([
      "FABRIC_LOADER_VERSION=0.16.2",
      "FABRIC_LAUNCHER_VERSION=1.1.2",
    ]);
    expect(files()).toEqual(INSTALLED);
    expect(existsSync(join(data, ".opscrew-pack"))).toBe(false);
  });

  it.each([
    ["FORGE", "forge", "52.1.22", "FORGE_VERSION=52.1.22"],
    ["NEOFORGE", "neoforge", "21.1.268", "NEOFORGE_VERSION=21.1.268"],
  ])("names %s's loader", async (type, name, version, line) => {
    releases = { AAAAAAAA: { dependencies: { minecraft: "1.21.1", [name]: version } } };
    expect(await start({ type })).toEqual([line]);
  });

  it("prefers a server's own settings, and leaves out what isn't a pack's", async () => {
    releases = {
      AAAAAAAA: {
        overrides: {
          "overrides/config/a.toml": "both",
          "server-overrides/config/a.toml": "server",
          "overrides/ops.json": "[]",
          "overrides/world/level.dat": "x",
          "overrides/.rcon-cli.env": "x",
          "client-overrides/options.txt": "client",
        },
      },
    };
    await start();
    expect(files()).toEqual({ "config/a.toml": "server", "mods/lithium.jar": "lithium 1" });
    for (const path of ["ops.json", "world/level.dat", ".rcon-cli.env"]) {
      expect(logs.join("\n")).toContain(`left out ${path}:`);
    }
  });

  it("asks nothing of the network again once it is installed", async () => {
    const lines = await start();
    asked = [];
    expect(await start()).toEqual(lines);
    expect(asked).toEqual([]);
  });
});

describe("what it refuses, changing nothing", () => {
  const mod = (more: Partial<Mod>): Release => ({
    mods: [
      { path: "mods/good.jar", body: "good" },
      { path: "mods/bad.jar", body: "bad", ...more },
    ],
  });
  it.each<[string, Release, Partial<Options>, RegExp]>([
    ["another host", mod({ url: "https://github.com/a/b.jar" }), {}, /isn't on cdn\.modrinth\.com/],
    [
      "a host that only starts alike",
      mod({ url: "https://cdn.modrinth.com.example.com/b" }),
      {},
      /isn't on/,
    ],
    ["another port", mod({ url: "https://cdn.modrinth.com:8443/b" }), {}, /isn't on/],
    ["plain http", mod({ url: "http://cdn.modrinth.com/b.jar" }), {}, /isn't on/],
    [
      "the pack on another host",
      { archive: { url: "https://example.com/p" } },
      {},
      /the pack isn't on/,
    ],
    [
      "a wrong hash",
      mod({ hash: sha512("other") }),
      {},
      /mods\/bad\.jar isn't the file the pack names/,
    ],
    ["a file without a hash", mod({ hash: "" }), {}, /no SHA-512/],
    ["a longer file", mod({ size: 2 }), {}, /isn't the file the pack names/],
    ["a wrong hash of the pack", { archive: { hash: sha512("x") } }, {}, /the pack isn't the file/],
    ["a mod outside the folder", mod({ path: "../bad.jar" }), {}, /outside the server's folder/],
    ["a mod at an absolute path", mod({ path: "/etc/bad" }), {}, /outside the server's folder/],
    [
      "a mod with a backslash",
      mod({ path: "mods\\..\\..\\bad" }),
      {},
      /outside the server's folder/,
    ],
    [
      "a setting outside",
      { overrides: { "overrides/a/../../b": "x" } },
      {},
      /outside the server's folder/,
    ],
    ["a mod in the world", mod({ path: "world/bad.jar" }), {}, /isn't a pack's/],
    ["a mod over OpsCrew's record", mod({ path: ".opscrew-pack.json" }), {}, /isn't a pack's/],
    ["a link", { mode: 0o120777 }, {}, /a link instead of a file/],
    [
      "Quilt",
      { dependencies: { minecraft: "1.21.1", "quilt-loader": "0.26" } },
      {},
      /needs quilt-loader/,
    ],
    ["no loader", { dependencies: { minecraft: "1.21.1" } }, {}, /needs no mod loader/],
    ["two loaders", { dependencies: { ...FABRIC, forge: "52" } }, {}, /fabric-loader and forge/],
    [
      "a loader's odd version",
      { dependencies: { ...FABRIC, "fabric-loader": "1 2" } },
      {},
      /no loader version/,
    ],
    ["another loader than set", {}, { type: "FORGE" }, /is for FABRIC, but .* set to FORGE/],
    [
      "another Minecraft than set",
      {},
      { minecraft: "1.21.4" },
      /Minecraft 1\.21\.1, but .* 1\.21\.4/,
    ],
    ["another project's version", { project: "PROJECT2" }, {}, /isn't one of example-pack/],
    ["an unknown version", {}, { version: "BBBBBBBB" }, /has no version BBBBBBBB/],
    ["a version number", {}, { version: "1.2.0" }, /isn't a version id/],
    ["no pack", {}, { pack: "" }, /id or name isn't valid/],
    ["a path as the pack", {}, { pack: "../version" }, /id or name isn't valid/],
  ])("%s", async (_, release, more, message) => {
    put("mods/own.jar", "mine");
    releases = { AAAAAAAA: release };
    await expect(start(more)).rejects.toThrow(message);
    expect(files()).toEqual({ "mods/own.jar": "mine" });
    expect(readdirSync(data).filter((name) => name !== ".opscrew-pack")).toEqual(["mods"]);
  });

  it("a folder that is a link to outside", async () => {
    const outside = join(tmp, `outside-${run}`);
    mkdirSync(outside);
    symlinkSync(outside, join(data, "mods"), "junction");
    await expect(start()).rejects.toThrow(/mods in the server's folder is a link/);
    expect(readdirSync(outside)).toEqual([]);
  });
});

describe("a start that was stopped or failed", () => {
  it("tries again when Modrinth fails, and says so when it keeps failing", async () => {
    failing = { "lithium.jar": 2 };
    await start();
    expect(files()).toEqual(INSTALLED);

    rmSync(join(data, ".opscrew-pack.json"));
    failing = { "/version/": 9 };
    await expect(start()).rejects.toThrow(/couldn't get version AAAAAAAA: Modrinth answered 503/);
  });

  it("starts over from any point, and leaves the owner's files alone", async () => {
    put("mods/own.jar", "mine");
    put("world/level.dat", "my world");
    await start();
    // Stopped while placing: the record is there but not done, a file is missing, and work is left.
    const recordFile = join(data, ".opscrew-pack.json");
    const record = JSON.parse(readFileSync(recordFile, "utf8"));
    writeFileSync(recordFile, JSON.stringify({ ...record, done: false }));
    rmSync(join(data, "mods/lithium.jar"));
    put(".opscrew-pack/0", "half a fi");
    await start();
    expect(files()).toEqual({
      ...INSTALLED,
      "mods/own.jar": "mine",
      "world/level.dat": "my world",
    });
    expect(existsSync(join(data, ".opscrew-pack"))).toBe(false);
  });

  it("fetches only what is missing when a start failed on one file", async () => {
    const mods = [1, 2, 3, 4].map((n) => ({ path: `mods/${n}.jar`, body: `mod ${n}` }));
    // One file in two places, which the pack may do.
    releases = { AAAAAAAA: { mods: [...mods, { path: "mods/again.jar", body: "mod 1" }] } };
    failing = { "mods/3.jar": 9 };
    await expect(start()).rejects.toThrow(/couldn't get mods\/3\.jar/);
    expect(files()).toEqual({});

    // The first is kept, and the second isn't what was checked any more, so it is fetched again.
    const work = join(data, ".opscrew-pack");
    writeFileSync(join(work, sha512("mods/2.jar")), "mod X");
    failing = {};
    asked = [];
    await start();
    expect(asked.filter((url) => url.startsWith(CDN)).map((url) => url.split("/").at(-1))).toEqual([
      "2.jar",
      "3.jar",
      "4.jar",
      "again.jar",
    ]);
    expect(files()).toEqual({
      "config/lithium.properties": "fast=true",
      "mods/1.jar": "mod 1",
      "mods/2.jar": "mod 2",
      "mods/3.jar": "mod 3",
      "mods/4.jar": "mod 4",
      "mods/again.jar": "mod 1",
    });
    expect(existsSync(work)).toBe(false);
  });

  it("keeps no download of a pack that isn't wanted any more", async () => {
    releases = { AAAAAAAA: { dependencies: { minecraft: "1.20.1" } }, BBBBBBBB: {} };
    await expect(start()).rejects.toThrow(/is for Minecraft 1\.20\.1/);
    asked = [];
    await expect(start()).rejects.toThrow(/is for Minecraft 1\.20\.1/);
    expect(asked).not.toContain(`${CDN}/AAAAAAAA/pack.mrpack`);
    writeFileSync(join(data, ".opscrew-pack", "left"), "x");
    await expect(start({ version: "BBBBBBBB", minecraft: "1.21.4" })).rejects.toThrow(/1\.21\.4/);
    expect(existsSync(join(data, ".opscrew-pack", "left"))).toBe(false);
    await start({ version: "BBBBBBBB" });
    expect(files()).toEqual(INSTALLED);
  });

  it.each(["ENOSPC", "EDQUOT"])("gives the space back on a full disk (%s)", async (code) => {
    const MB = 1024 ** 2;
    const mods = [1, 2, 3].map((n) => ({ path: `mods/${n}.jar`, body: String(n).repeat(MB) }));
    releases = { AAAAAAAA: { mods } };
    // The pack and the first mod fit.
    let opened = 0;
    const open = (path: string) =>
      ++opened <= 2
        ? createWriteStream(path)
        : new Writable({
            write: (_chunk, _encoding, done) =>
              done(Object.assign(new Error(`${code}: no space left on device, write`), { code })),
          });
    await expect(start({ open })).rejects.toThrow(
      /the server's disk is full.* needs about 4 MB of free space/,
    );
    expect(opened).toBe(3);
    expect(readdirSync(data)).toEqual([]);
  });

  it("starts over when its record is cut off", async () => {
    await start();
    writeFileSync(join(data, ".opscrew-pack.json"), '{"wan');
    await start();
    expect(files()).toEqual(INSTALLED);
  });
});

describe("another version of the pack", () => {
  const next: Release = {
    mods: [
      { path: "mods/lithium.jar", body: "lithium 2" },
      { path: "mods/new.jar", body: "new" },
    ],
    overrides: { "overrides/config/lithium.properties": "fast=very" },
  };
  beforeEach(() => {
    const extra = { path: "mods/old.jar", body: "old" };
    releases = { AAAAAAAA: { mods: [...MODS, extra] }, BBBBBBBB: next };
  });

  it("replaces its own files and removes those it no longer has", async () => {
    await start();
    await start({ version: "BBBBBBBB" });
    expect(files()).toEqual({
      "config/lithium.properties": "fast=very",
      "mods/lithium.jar": "lithium 2",
      "mods/new.jar": "new",
    });
  });

  it("keeps what the owner changed or added", async () => {
    await start();
    put("config/lithium.properties", "fast=mine");
    put("mods/old.jar", "my build");
    put("mods/new.jar", "my own mod");
    await start({ version: "BBBBBBBB" });
    expect(files()).toEqual({
      "config/lithium.properties": "fast=mine",
      "mods/lithium.jar": "lithium 2",
      "mods/new.jar": "my own mod",
      "mods/old.jar": "my build",
    });
    expect(logs.join("\n")).toContain("kept mods/new.jar as it is on the server");
  });

  it("goes back when the new one was stopped halfway", async () => {
    await start();
    await start({ version: "BBBBBBBB" });
    // As if stopped after the first file: both versions' files are known as the pack's.
    const recordFile = join(data, ".opscrew-pack.json");
    const record = JSON.parse(readFileSync(recordFile, "utf8"));
    record.done = false;
    record.files["config/lithium.properties"].push(sha512("fast=true"));
    record.files["mods/old.jar"] = [sha512("old")];
    writeFileSync(recordFile, JSON.stringify(record));
    put("config/lithium.properties", "fast=true");
    put("mods/old.jar", "old");
    await start();
    expect(files()).toEqual({ ...INSTALLED, "mods/old.jar": "old" });
  });
});
