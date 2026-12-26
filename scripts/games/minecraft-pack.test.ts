import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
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
import { deflateRawSync, gzipSync } from "node:zlib";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = "../../templates/game-minecraft-modrinth/files/opscrew-minecraft-pack.mjs";
interface Options {
  data: string;
  file?: string;
  key?: string;
  leaveOut?: string;
  known?: unknown;
  pack?: string;
  version?: string;
  type?: string;
  minecraft?: string;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  log: (line: string) => void;
  pause: () => Promise<void>;
  /** Opens a file to write a download to. */
  open?: (path: string) => Writable;
}
interface Step {
  env: Record<string, string | undefined>;
  fetch: Options["fetch"];
  print: (line: string) => void;
  say: (line: string) => void;
  pause: () => Promise<void>;
}
const { install, main } = (await import(SCRIPT)) as {
  install: (o: Options) => Promise<string[]>;
  main: (step: Step) => Promise<number>;
};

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
    ["a file without a hash", mod({ hash: "" }), {}, /no hash to check it by/],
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
    releases = { AAAAAAAA: { dependencies: { ...FABRIC, minecraft: "1.20.1" } }, BBBBBBBB: {} };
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

describe("an older Minecraft version than the world's", () => {
  /** One tag of Minecraft's saved data, with what follows its name. */
  const tag = (kind: number, name: string, ...body: Buffer[]) =>
    Buffer.concat([Buffer.from([kind, 0, name.length]), Buffer.from(name), ...body]);
  const text = (name: string, value: string) =>
    tag(8, name, Buffer.from([0, value.length]), Buffer.from(value));
  const end = Buffer.from([0]);
  /** A world's `level.dat`: a mod loader's own strings come before Minecraft's version. */
  const level = (version: string) =>
    gzipSync(
      Buffer.concat([
        tag(10, ""),
        tag(10, "fml", text("Version", "9.9.9"), text("Name", "9.9.9"), end),
        tag(10, "Data", text("LevelName", "9.9.9")),
        tag(10, "Version", tag(3, "Id", Buffer.alloc(4)), text("Name", version), end),
        end,
        end,
      ]),
    );
  function world(content: Buffer, name = "level.dat") {
    mkdirSync(join(data, "world"), { recursive: true });
    writeFileSync(join(data, "world", name), content);
  }

  it.each(["1.21.2", "1.21.10", "1.22", "2.0.1"])("is refused after %s", async (version) => {
    world(level(version));
    await expect(start()).rejects.toThrow(
      `the server's world was last saved by Minecraft ${version}, and the older 1.21.1 would damage it.`,
    );
    expect(asked).toEqual([]);
    expect(existsSync(join(data, ".opscrew-pack.json"))).toBe(false);
  });

  it.each([
    ["the same version", level("1.21.1")],
    ["an older one", level("1.20.6")],
    ["one with fewer numbers", level("1.21")],
    ["a snapshot", level("25w14a")],
    ["a file that isn't a world's", Buffer.from("not packed")],
    ["a world that names none", gzipSync(tag(10, "Version"))],
  ])("isn't seen in %s", async (_what, content) => {
    world(content);
    await start();
    expect(existsSync(join(data, "mods/lithium.jar"))).toBe(true);
  });

  it.each([
    ["is missing", undefined],
    ["isn't a world's", Buffer.from("not packed")],
    ["is cut off", level("1.21.4").subarray(0, 40)],
    ["is empty", Buffer.alloc(0)],
  ])("is refused by level.dat_old when level.dat %s", async (_what, content) => {
    world(level("1.21.4"), "level.dat_old");
    if (content !== undefined) world(content);
    await expect(start()).rejects.toThrow("last saved by Minecraft 1.21.4");
    // A good level.dat counts alone.
    world(level("1.21.1"));
    await start();
  });

  it("is refused for an installed pack too, until the world is an older one again", async () => {
    await start();
    world(level("1.21.4"));
    await expect(start()).rejects.toThrow("last saved by Minecraft 1.21.4");
    world(level("1.21.1"));
    await start();
  });
});

describe("a CurseForge pack", () => {
  const KEY = randomUUID();
  const API = "https://api.curseforge.com/v1";
  const EDGE = "https://edge.forgecdn.net/files";
  const PACK = 900;
  const hashOf = (algorithm: string, text: Buffer | string) =>
    createHash(algorithm).update(text).digest("hex");

  /** A mod as CurseForge has it: its project and file numbers, and what differs from the plain one. */
  interface CfMod {
    project: number;
    file: number;
    slug: string;
    body: string;
    required?: boolean;
    classId?: number;
    gameVersions?: string[];
    /** Its file, when CurseForge says something else of it. */
    says?: Record<string, unknown>;
  }
  const LITHIUM: CfMod = { project: 1, file: 11, slug: "lithium", body: "lithium 1" };
  let mods: CfMod[] = [];
  let manifest: Record<string, unknown> = {};
  let archive: Record<string, unknown> = {};
  let requests: { url: string; init: RequestInit }[] = [];
  /** Where a download is sent on to. */
  let moved: Record<string, string> = {};

  beforeEach(() => {
    [mods, manifest, archive, requests, moved] = [[LITHIUM], {}, {}, [], {}];
  });

  const address = ({ file, slug }: CfMod) => `${EDGE}/0/${file}/${slug}.jar`;
  const fileOf = (mod: CfMod) => ({
    id: mod.file,
    modId: mod.project,
    fileName: `${mod.slug}.jar`,
    fileLength: mod.body.length,
    hashes: [
      { algo: 2, value: hashOf("md5", mod.body) },
      { algo: 1, value: hashOf("sha1", mod.body) },
    ],
    gameVersions: mod.gameVersions ?? ["1.21.1", "Fabric"],
    downloadUrl: address(mod),
    ...mod.says,
  });
  const zip = () =>
    zipOf({
      "manifest.json": JSON.stringify({
        manifestType: "minecraftModpack",
        manifestVersion: 1,
        minecraft: { version: "1.21.1", modLoaders: [{ id: "fabric-0.16.2", primary: true }] },
        files: mods.map(({ project, file, required = true }) => ({
          projectID: project,
          fileID: file,
          required,
        })),
        overrides: "overrides",
        ...manifest,
      }),
      "overrides/config/lithium.properties": "fast=true",
      "overrides/server.properties": "motd=theirs",
    });

  async function curse(url: string, init: RequestInit): Promise<Response> {
    requests.push({ url, init });
    if (moved[url]) return new Response(null, { status: 302, headers: { location: moved[url] } });
    const body = () => JSON.parse(String(init.body)) as Record<string, number[]>;
    if (url === `${API}/mods/files`) {
      const pack = {
        id: PACK,
        modId: 90,
        fileName: "pack.zip",
        fileLength: zip().length,
        hashes: [{ algo: 1, value: hashOf("sha1", zip()) }],
        downloadUrl: `${EDGE}/0/900/pack.zip`,
        ...archive,
      };
      const known = [pack, ...mods.map(fileOf)];
      return Response.json({ data: known.filter(({ id }) => body().fileIds?.includes(id)) });
    }
    if (url === `${API}/mods`) {
      const known = [
        { id: 90, slug: "example-pack", classId: 4471 },
        ...mods.map(({ project, slug, classId = 6 }) => ({ id: project, slug, classId })),
      ];
      return Response.json({ data: known.filter(({ id }) => body().modIds?.includes(id)) });
    }
    if (url === `${EDGE}/0/900/pack.zip`) return new Response(new Uint8Array(zip()));
    const mod = mods.find((each) => address(each) === url || url.endsWith(`/moved/${each.slug}`));
    return mod ? new Response(mod.body) : new Response("", { status: 404 });
  }

  const startCf = (more: Partial<Options> = {}) =>
    install({
      data,
      file: String(PACK),
      key: KEY,
      type: "FABRIC",
      minecraft: "1.21.1",
      fetch: curse,
      log: (line) => logs.push(line),
      pause: async () => {},
      ...more,
    });
  const PLACED = { "config/lithium.properties": "fast=true", "mods/lithium.jar": "lithium 1" };

  it("places its mods and settings, the key only in the API's header", async () => {
    expect(await startCf()).toEqual([
      "FABRIC_LOADER_VERSION=0.16.2",
      "FABRIC_LAUNCHER_VERSION=1.1.2",
    ]);
    expect(files()).toEqual(PLACED);
    expect(logs.join("\n")).toContain("left out server.properties:");
    for (const { url, init } of requests) {
      const headers = new Headers(init.headers);
      expect(headers.get("x-api-key"), url).toBe(url.startsWith(`${API}/`) ? KEY : null);
      expect(init.redirect).toBe(url.startsWith(`${API}/`) ? "error" : "manual");
      expect(url).not.toContain(KEY);
    }
    expect(logs.join("\n")).not.toContain(KEY);
    expect(readFileSync(join(data, ".opscrew-pack.json"), "utf8")).not.toContain(KEY);
  });

  it.each([
    ["FORGE", "forge-52.1.22", "FORGE_VERSION=52.1.22"],
    ["NEOFORGE", "neoforge-21.1.268", "NEOFORGE_VERSION=21.1.268"],
  ])("names %s's loader", async (type, id, line) => {
    manifest = { minecraft: { version: "1.21.1", modLoaders: [{ id, primary: true }] } };
    expect(await startCf({ type })).toEqual([line]);
  });

  it("starts again without the network or the key once it is installed", async () => {
    const lines = await startCf();
    requests = [];
    expect(await startCf({ key: undefined })).toEqual(lines);
    expect(requests).toEqual([]);
  });

  it("asks for a large pack's files in parts", async () => {
    mods = Array.from({ length: 120 }, (_, i) => ({
      project: i + 1000,
      file: i + 2000,
      slug: `mod-${i}`,
      body: `mod ${i}`,
    }));
    await startCf();
    expect(Object.keys(files())).toHaveLength(121);
    const asked = requests.filter(({ url }) => url.startsWith(API)).map(({ init }) => init.body);
    expect(asked).toHaveLength(1 + 3 + 3);
  });

  it("leaves out what a server doesn't run, and says which", async () => {
    const other = (project: number, slug: string, more: Partial<CfMod> = {}): CfMod => ({
      ...{ project, file: project + 100, slug, body: slug },
      ...more,
    });
    mods = [
      LITHIUM,
      other(2, "marked", { gameVersions: ["1.21.1", "Client"] }),
      other(3, "both", { gameVersions: ["1.21.1", "Client", "Server"] }),
      other(4, "listed"),
      other(5, "listed-here"),
      other(6, "kept", { gameVersions: ["Client"] }),
      other(7, "textures", { classId: 12 }),
      other(8, "optional", { required: false }),
      other(9, "by-name"),
      other(10, "by-number"),
    ];
    const known = {
      globalExcludes: ["listed", "kept"],
      globalForceIncludes: [],
      modpacks: { "example-pack": { excludes: ["listed-here"], forceIncludes: ["kept"] } },
    };
    await startCf({ known, leaveOut: "By-Name, 10" });
    expect(Object.keys(files())).toEqual([
      "config/lithium.properties",
      "mods/both.jar",
      "mods/kept.jar",
      "mods/lithium.jar",
    ]);
    const log = logs.join("\n");
    for (const slug of ["marked", "listed", "listed-here"]) {
      expect(log).toContain(`left out ${slug}: it's only for players.`);
    }
    expect(log).toContain("left out textures: it isn't a mod.");
    expect(log).toContain("left out optional: the pack says it's optional.");
    expect(log).toContain("left out by-name: the server's settings say so.");
    expect(log).toContain("left out by-number: the server's settings say so.");

    // Naming one more later takes only that mod away.
    await startCf({ known, leaveOut: "by-name,10,both" });
    expect(files()).not.toHaveProperty("mods/both.jar");
    expect(files()).toHaveProperty("mods/kept.jar");
  });

  it("checks a file by its MD5 where CurseForge has no SHA-1, also on its other host", async () => {
    const says = { hashes: [{ algo: 2, value: hashOf("md5", LITHIUM.body).toUpperCase() }] };
    mods = [{ ...LITHIUM, says }];
    moved = { [address(LITHIUM)]: "https://mediafilez.forgecdn.net/moved/lithium" };
    await startCf();
    expect(files()).toEqual(PLACED);
  });

  const blocked: CfMod = {
    ...{ project: 5, file: 55, slug: "blocked", body: "by hand" },
    says: { downloadUrl: null },
  };

  it("names each mod to download by hand, and goes on once it is there", async () => {
    mods = [LITHIUM, blocked];
    await expect(startCf()).rejects.toThrow(
      /blocked \(5\): https:\/\/www\.curseforge\.com\/minecraft\/mc-mods\/blocked\/files\/55$/,
    );
    expect(files()).toEqual({});

    put("mods/blocked.jar", "another file");
    await expect(startCf()).rejects.toThrow(/allow downloads only on CurseForge itself/);
    put("mods/blocked.jar", "by hand");
    await startCf();
    expect(files()).toEqual({ ...PLACED, "mods/blocked.jar": "by hand" });

    // It is the owner's own: a pack without it leaves it there.
    mods = [LITHIUM];
    await startCf({ leaveOut: "blocked" });
    expect(files()).toHaveProperty("mods/blocked.jar");
  });

  it("starts without such a mod when the settings leave it out", async () => {
    mods = [LITHIUM, blocked];
    await startCf({ leaveOut: "5" });
    expect(files()).toEqual(PLACED);
  });

  it.each<[string, () => void, Partial<Options>, RegExp]>([
    ["no file number", () => {}, { file: "" }, /isn't a number/],
    ["an address for the file", () => {}, { file: "../1" }, /isn't a number/],
    ["odd mods to leave out", () => {}, { leaveOut: "a b" }, /to leave out aren't/],
    ["no key", () => {}, { key: undefined }, /there is no CurseForge API key/],
    ["a key that is none", () => {}, { key: "a\nb" }, /there is no CurseForge API key/],
    ["an unknown file", () => {}, { file: "901" }, /has no file 901/],
    [
      "a pack its author keeps on CurseForge",
      () => {
        archive = { downloadUrl: null };
      },
      {},
      /so it can't be installed/,
    ],
    [
      "a pack without a hash",
      () => {
        archive = { hashes: [] };
      },
      {},
      /the pack has no hash/,
    ],
    [
      "a pack on another host",
      () => {
        archive = { downloadUrl: "https://example.com/pack.zip" };
      },
      {},
      /the pack isn't on edge\.forgecdn\.net or/,
    ],
    [
      "a download sent elsewhere",
      () => {
        moved = { [address(LITHIUM)]: "https://example.com/lithium" };
      },
      {},
      /mods\/lithium\.jar isn't on/,
    ],
    [
      "a download that never ends up anywhere",
      () => {
        moved = { [address(LITHIUM)]: address(LITHIUM) };
      },
      {},
      /too many redirects/,
    ],
    [
      "a wrong hash",
      () => {
        mods = [{ ...LITHIUM, says: { hashes: [{ algo: 1, value: hashOf("sha1", "x") }] } }];
      },
      {},
      /mods\/lithium\.jar isn't the file the pack names/,
    ],
    [
      "a file of another project",
      () => {
        mods = [{ ...LITHIUM, says: { modId: 77 } }];
      },
      {},
      /no longer has a file of the pack: lithium, file 11/,
    ],
    [
      "a file's name with a folder",
      () => {
        mods = [{ ...LITHIUM, says: { fileName: "a/b.jar" } }];
      },
      {},
      /has a folder in its file's name/,
    ],
    [
      "a file's name outside",
      () => {
        mods = [{ ...LITHIUM, says: { fileName: "../b.jar" } }];
      },
      {},
      /outside the server's folder/,
    ],
    [
      "a server pack",
      () => {
        manifest = { manifestType: "other" };
      },
      {},
      /isn't of the format/,
    ],
    [
      "Quilt",
      () => {
        manifest = { minecraft: { version: "1.21.1", modLoaders: [{ id: "quilt-0.26" }] } };
      },
      {},
      /needs quilt-0\.26/,
    ],
    ["another loader than set", () => {}, { type: "FORGE" }, /is for FABRIC, but .* set to FORGE/],
    ["another Minecraft than set", () => {}, { minecraft: "1.21.4" }, /Minecraft 1\.21\.1, but/],
    [
      "an odd folder of settings",
      () => {
        manifest = { overrides: "../x" };
      },
      {},
      /no folder of settings/,
    ],
  ])("refuses %s, changing nothing", async (_, arrange, more, message) => {
    put("mods/own.jar", "mine");
    arrange();
    await expect(startCf(more)).rejects.toThrow(message);
    expect(files()).toEqual({ "mods/own.jar": "mine" });
    expect(readdirSync(data).filter((name) => name !== ".opscrew-pack")).toEqual(["mods"]);
  });

  /** The step as the entrypoint runs it: how it ends and what it prints. */
  const step = async (fetch: Options["fetch"] = curse) => {
    const root = join(data, "root");
    mkdirSync(join(root, "data"), { recursive: true });
    const printed: string[] = [];
    const code = await main({
      env: {
        OPSCREW_GAME_ROOT: root,
        GAMESRV_CURSEFORGE_FILE: String(PACK),
        CURSEFORGE_API_KEY: KEY,
        TYPE: "FABRIC",
        VERSION: "1.21.1",
      },
      fetch,
      print: (line) => printed.push(line),
      say: (line) => logs.push(line),
      pause: async () => {},
    });
    return { code, printed };
  };
  /** What only the owner can solve, so the entrypoint may wait. */
  const OWNERS = { code: 78, printed: [] };
  const packDownloads = () => requests.filter(({ url }) => url.endsWith("/pack.zip")).length;

  it("says when only the owner can go on, and fetches the pack once", async () => {
    mods = [LITHIUM, blocked];
    expect(await step()).toEqual(OWNERS);
    expect(await step()).toEqual(OWNERS);
    expect(packDownloads()).toBe(1);
    const log = logs.join("\n");
    expect(log).toContain("CurseForge pack: the authors of 1 of its mods allow downloads only");
    expect(log).toContain("a new mods folder must belong to that user");
    expect(log).toContain("couldn't read the image's list of mods that are only for players");
    expect(log).not.toContain(KEY);

    put("root/data/mods/blocked.jar", "by hand");
    expect(await step()).toEqual({
      code: 0,
      printed: ["FABRIC_LOADER_VERSION=0.16.2\nFABRIC_LAUNCHER_VERSION=1.1.2"],
    });
    expect(packDownloads()).toBe(1);
  });

  it("ends as something to try again when CurseForge doesn't answer", async () => {
    expect((await step(async () => new Response("", { status: 503 }))).code).toBe(1);
  });

  // Windows has no such modes, and root may read and write everything.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "names a file or a folder the game's user may not use, before it downloads a mod",
    async () => {
      mods = [LITHIUM, blocked];
      put("root/data/mods/blocked.jar", "by hand");
      const file = join(data, "root/data/mods/blocked.jar");
      const folder = join(data, "root/data/mods");
      chmodSync(file, 0o000);
      expect(await step()).toEqual(OWNERS);
      expect(logs.at(-1)).toContain("isn't allowed to use mods/blocked.jar.");
      chmodSync(file, 0o644);

      chmodSync(folder, 0o555);
      expect(await step()).toEqual(OWNERS);
      expect(logs.at(-1)).toContain("isn't allowed to use mods.");
      chmodSync(folder, 0o755);
      expect(requests.map(({ url }) => url)).not.toContain(address(LITHIUM));

      expect((await step()).code).toBe(0);
    },
  );

  it("says so when CurseForge refuses the key, without it", async () => {
    const fetch = async () => new Response(`no ${KEY}`, { status: 403 });
    const error = await startCf({ fetch }).catch((e: Error) => e);
    expect(String(error)).toContain("CurseForge refused the API key");
    expect(String(error)).not.toContain(KEY);
  });
});
