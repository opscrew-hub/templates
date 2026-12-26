// Installs the Modrinth modpack this server is pinned to, before the game starts.
//
// `opscrew-game-entrypoint.sh` runs it as the game's user and exports the lines it prints, which
// tell the image which mod loader the pack needs. Everything else it says goes to the log.
//
// What it refuses, and then the game doesn't start:
// - a pack of another project, Minecraft version or mod loader than the settings say;
// - a file from any host but Modrinth's own, `cdn.modrinth.com`;
// - a file whose SHA-512 or size isn't the one the pack names;
// - a path outside the data folder, or through a link in it.
//
// What it never touches: a file it didn't write itself, or one that changed since. It knows its own
// by the SHA-512 it keeps in `.opscrew-pack.json`, written before the first file is placed. So a
// start that was stopped halfway begins again, and a finished one needs no network. Every download
// is checked before the first file is placed, so a refused pack changes nothing. Until the pack is
// installed, what was downloaded stays in `.opscrew-pack`, so the next start fetches only the rest.
// On a full disk it goes: the server's other apps use the same disk.
import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";

const API = "https://api.modrinth.com/v2";
const CDN = "cdn.modrinth.com";
const HEADERS = { "user-agent": "opscrew-hub/templates" };
const RECORD = ".opscrew-pack.json";
const WORK = ".opscrew-pack";
const MAX_FILE = 1024 ** 3;
const MAX_UNPACKED = 4 * 1024 ** 3;
const TRIES = 4;

/** The pack's name for each loader, the setting's, and what the image reads. */
const LOADERS = {
  "fabric-loader": {
    type: "FABRIC",
    lines: (version) => [`FABRIC_LOADER_VERSION=${version}`, "FABRIC_LAUNCHER_VERSION=1.1.2"],
  },
  forge: { type: "FORGE", lines: (version) => [`FORGE_VERSION=${version}`] },
  neoforge: { type: "NEOFORGE", lines: (version) => [`NEOFORGE_VERSION=${version}`] },
};

/** What the owner, the image or the loader writes at the top of the data folder, never a pack. */
const NOT_THE_PACKS = new Set([
  "banned-ips.json",
  "banned-players.json",
  "eula.txt",
  "libraries",
  "ops.json",
  "run.sh",
  "server.properties",
  "usercache.json",
  "user_jvm_args.txt",
  "versions",
  "whitelist.json",
  "world",
]);

/** A refusal: its message is all the log gets. */
export class PackError extends Error {}

function fail(message) {
  throw new PackError(message);
}

/** Whether `error` says that the disk, or this user's share of it, is full. */
const isFull = (error) => error?.code === "ENOSPC" || error?.code === "EDQUOT";

const sha512 = (bytes) => createHash("sha512").update(bytes).digest("hex");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** `path` as the pack gives it, refused unless it stays inside the data folder. */
export function safePath(path) {
  const parts = typeof path === "string" ? path.split("/") : [];
  const bad =
    parts.length === 0 ||
    path.length > 1000 ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: a path with one is refused.
    /[\\\u0000-\u001f\u007f]|^[A-Za-z]:/.test(path) ||
    parts.some((part) => part === "" || part === "." || part === "..");
  if (bad) fail(`the pack has a file outside the server's folder (${JSON.stringify(path)}).`);
  return path;
}

/** Whether the first part of `path` belongs to the owner, the image, the loader or OpsCrew. */
function reserved(path) {
  const [first] = path.split("/");
  return first.startsWith(".") || NOT_THE_PACKS.has(first);
}

/** What is at `path`: nothing, a plain file, or something else. */
function kindOf(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return "nothing";
  if (stat.isFile()) return "file";
  return stat.isDirectory() ? "folder" : "other";
}

async function hashOfFile(path) {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** Runs `attempt` again when the network or Modrinth fails, never after a refusal or on a full disk. */
async function retried(what, attempt, pause) {
  for (let n = 1; ; n++) {
    try {
      return await attempt();
    } catch (error) {
      if (error instanceof PackError || isFull(error)) throw error;
      if (n === TRIES) {
        fail(
          `couldn't get ${what}: ${error.cause?.message ?? error.message}. Start it again later.`,
        );
      }
      await pause(1000 * 2 ** n);
    }
  }
}

/** Modrinth's answer to `path` of its API. */
function ask(path, what, { fetch, pause }) {
  return retried(
    what,
    async () => {
      const answer = await fetch(`${API}${path}`, {
        headers: HEADERS,
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
      if (answer.status === 404) fail(`Modrinth has no ${what}. Check the template's settings.`);
      if (!answer.ok) throw new Error(`Modrinth answered ${answer.status}`);
      return answer.json();
    },
    pause,
  );
}

/** The first of `urls` on Modrinth's own host, refused when there is none. */
export function modrinthUrl(urls, what) {
  for (const text of Array.isArray(urls) ? urls : []) {
    const url = URL.canParse(text) ? new URL(text) : null;
    if (url?.protocol === "https:" && url.host === CDN && !url.username && !url.password) {
      return url.href;
    }
  }
  return fail(`${what} isn't on ${CDN}, the only host this server downloads from.`);
}

/**
 * Downloads `url` to `to`, refused unless its size and SHA-512 are the ones named. Returns whether
 * it had to: an earlier start may have left the file there, used only when its SHA-512 is right.
 */
async function download({ url, hash, size, what, to }, { fetch, pause, open }) {
  if (!/^[0-9a-f]{128}$/.test(hash ?? "")) fail(`${what} has no SHA-512 to check it by.`);
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE) {
    fail(`${what} has no size, or is over 1 GB.`);
  }
  if (kindOf(to) === "file" && (await hashOfFile(to)) === hash) return false;
  rmSync(to, { recursive: true, force: true });
  await retried(
    what,
    async () => {
      const answer = await fetch(url, {
        headers: HEADERS,
        redirect: "error",
        signal: AbortSignal.timeout(600_000),
      });
      if (!answer.ok || !answer.body) throw new Error(`Modrinth answered ${answer.status}`);
      const digest = createHash("sha512");
      const file = open(to, { flags: "w" });
      const closed = new Promise((done, broken) => file.on("close", done).on("error", broken));
      closed.catch(() => {});
      let got = 0;
      try {
        for await (const chunk of answer.body) {
          got += chunk.length;
          if (got > size) break;
          digest.update(chunk);
          if (!file.write(chunk))
            await Promise.race([new Promise((ok) => file.once("drain", ok)), closed]);
        }
      } finally {
        file.end();
      }
      await closed;
      if (got < size) throw new Error("the download ended early");
      if (got > size || digest.digest("hex") !== hash) {
        fail(`${what} isn't the file the pack names: its size or SHA-512 differs.`);
      }
    },
    pause,
  );
  return true;
}

/** The files of a ZIP archive: each path with a function that unpacks it. */
export function readZip(zip) {
  const broken = () => fail("the pack isn't a ZIP archive this server can read.");
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) broken();
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) broken();
  const files = new Map();
  let total = 0;
  try {
    for (let i = 0; i < count; i++) {
      if (zip.readUInt32LE(at) !== 0x02014b50) broken();
      const flags = zip.readUInt16LE(at + 8);
      const method = zip.readUInt16LE(at + 10);
      const packed = zip.readUInt32LE(at + 20);
      const size = zip.readUInt32LE(at + 24);
      const nameLength = zip.readUInt16LE(at + 28);
      const link = ((zip.readUInt32LE(at + 38) >>> 16) & 0o170000) === 0o120000;
      const header = zip.readUInt32LE(at + 42);
      const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
      at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
      if (name.endsWith("/")) continue;
      total += size;
      if (link) fail(`the pack has a link instead of a file (${JSON.stringify(name)}).`);
      if (flags & 1 || (method !== 0 && method !== 8) || total > MAX_UNPACKED) broken();
      files.set(name, () => {
        const from = header + 30 + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28);
        const bytes = zip.subarray(from, from + packed);
        const file = method === 8 ? inflateRawSync(bytes, { maxOutputLength: size || 1 }) : bytes;
        if (file.length !== size) broken();
        return file;
      });
    }
  } catch (error) {
    if (error instanceof PackError) throw error;
    broken();
  }
  return files;
}

/** The pack's index and what the image needs for its loader, refused unless both fit the settings. */
export function readIndex(files, { type, minecraft }) {
  let index;
  try {
    index = JSON.parse(files.get("modrinth.index.json")().toString("utf8"));
  } catch {
    fail("the pack has no readable modrinth.index.json.");
  }
  if (index?.formatVersion !== 1 || index.game !== "minecraft" || !Array.isArray(index.files)) {
    fail("the pack's modrinth.index.json isn't of the format this server reads (1, minecraft).");
  }
  const { minecraft: wants, ...loaders } = index.dependencies ?? {};
  if (wants !== minecraft) {
    fail(`the pack is for Minecraft ${wants}, but the server's version is set to ${minecraft}.`);
  }
  const names = Object.keys(loaders);
  const loader = names.length === 1 && Object.hasOwn(LOADERS, names[0]) ? LOADERS[names[0]] : null;
  if (loader === null) {
    fail(
      `the pack needs ${names.join(" and ") || "no mod loader"}; this server runs packs for Fabric, Forge or NeoForge.`,
    );
  }
  if (loader.type !== type) {
    fail(`the pack is for ${loader.type}, but the server's mod loader is set to ${type}.`);
  }
  const version = loaders[names[0]];
  if (!/^[0-9A-Za-z.+-]{1,64}$/.test(version ?? "")) fail("the pack names no loader version.");
  return { index, lines: loader.lines(version) };
}

/**
 * Every file the pack puts on a server, by its path: a mod with where to download it, or bytes from
 * the archive (`server-overrides` over `overrides`). `log` hears what is left out.
 */
export function planOf(files, index, log) {
  const plan = new Map();
  for (const file of index.files) {
    const path = safePath(file?.path);
    if (file.env?.server === "unsupported") continue;
    if (reserved(path)) fail(`the pack downloads a file to ${path}, which isn't a pack's.`);
    const url = modrinthUrl(file.downloads, path);
    plan.set(path, { url, hash: file.hashes?.sha512, size: file.fileSize });
  }
  for (const folder of ["overrides/", "server-overrides/"]) {
    for (const [name, unpack] of files) {
      if (!name.startsWith(folder)) continue;
      const path = safePath(name.slice(folder.length));
      if (reserved(path)) log(`left out ${path}: it isn't a pack's to set.`);
      else {
        const bytes = unpack();
        plan.set(path, { unpack, hash: sha512(bytes), size: bytes.length });
      }
    }
  }
  return plan;
}

function readRecord(file) {
  try {
    const record = JSON.parse(readFileSync(file, "utf8"));
    if (typeof record.files === "object" && record.files !== null) return record;
  } catch {}
  return { done: false, files: {} };
}

/** Installs the pack into `data` when it isn't there yet, and returns the lines for the image. */
export async function install(options) {
  const { data } = options;
  // What the pack takes on the disk, in bytes, once it is known.
  const needs = { pack: 0, files: 0 };
  try {
    return await installPack(options, needs);
  } catch (error) {
    if (!isFull(error)) throw error;
    rmSync(join(data, WORK), { recursive: true, force: true });
    const size = Math.ceil((needs.pack + needs.files) / 1024 ** 2);
    const room = needs.files > 0 ? `The pack needs about ${size} MB of free space. ` : "";
    return fail(
      `the server's disk is full, so the pack's downloads were removed again. ${room}Free some space, then start the server again.`,
    );
  }
}

async function installPack(
  { data, pack, version, type, minecraft, fetch, log, pause = wait, open = createWriteStream },
  needs,
) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pack ?? ""))
    fail("the Modrinth pack's id or name isn't valid.");
  if (!/^[A-Za-z0-9]{8}$/.test(version ?? "")) {
    fail("the Modrinth version isn't a version id: 8 letters and digits, from the version's page.");
  }
  const recordFile = join(data, RECORD);
  const wanted = JSON.stringify([pack, version, type, minecraft]);
  const old = readRecord(recordFile);
  const work = join(data, WORK);
  const dropWork = () => rmSync(work, { recursive: true, force: true });
  if (old.done && old.wanted === wanted && Array.isArray(old.lines)) {
    dropWork();
    return old.lines;
  }

  // The downloads of an earlier start that didn't get to its end, unless another pack is wanted now.
  const workFor = join(work, "wanted");
  if (
    kindOf(work) !== "folder" ||
    kindOf(workFor) !== "file" ||
    readFileSync(workFor, "utf8") !== wanted
  ) {
    dropWork();
    mkdirSync(work);
    writeFileSync(workFor, wanted);
  }
  const net = { fetch, pause, open };
  log(`getting version ${version} of ${pack} from Modrinth.`);
  const project = await ask(`/project/${pack}`, `project ${pack}`, net);
  const release = await ask(`/version/${version}`, `version ${version}`, net);
  if (project.project_type !== "modpack") fail(`${pack} isn't a modpack.`);
  if (release.project_id !== project.id) fail(`version ${version} isn't one of ${pack}.`);
  const archives = (release.files ?? []).filter(({ filename }) => filename?.endsWith(".mrpack"));
  const archive = archives.find(({ primary }) => primary) ?? archives[0];
  if (!archive) fail(`version ${version} of ${pack} has no .mrpack file.`);
  const zip = join(work, "pack");
  const from = { url: modrinthUrl([archive.url], "the pack"), what: "the pack", to: zip };
  await download({ ...from, hash: archive.hashes?.sha512, size: archive.size }, net);

  const files = readZip(readFileSync(zip));
  const { index, lines } = readIndex(files, { type, minecraft });
  const plan = planOf(files, index, log);
  needs.pack = archive.size;
  for (const { size } of plan.values()) needs.files += Number.isSafeInteger(size) ? size : 0;

  // Everything is downloaded and checked before anything in the server's folder changes.
  const ours = (path) => (Object.hasOwn(old.files, path) ? old.files[path] : []);
  const place = [];
  let downloaded = 0;
  const record = { wanted, lines, done: false, files: { ...old.files } };
  for (const [path, file] of plan) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join("/");
      if (!["nothing", "folder"].includes(kindOf(join(data, parent)))) {
        fail(`${parent} in the server's folder is a link or a file, so ${path} can't go in it.`);
      }
    }
    const kind = kindOf(join(data, path));
    if (kind !== "nothing" && kind !== "file") fail(`${path} in the server's folder isn't a file.`);
    const there = kind === "file" ? await hashOfFile(join(data, path)) : null;
    if (there !== null && there !== file.hash && !ours(path).includes(there)) {
      log(`kept ${path} as it is on the server: it isn't the pack's, or was changed.`);
      delete record.files[path];
      continue;
    }
    record.files[path] = [...new Set([...ours(path), file.hash])];
    if (there === file.hash) continue;
    // By its place, since a pack may put one file in two.
    const staged = join(work, sha512(path));
    place.push([staged, path]);
    if (file.unpack) {
      rmSync(staged, { recursive: true, force: true });
      writeFileSync(staged, file.unpack());
    } else if (await download({ ...file, what: path, to: staged }, net)) {
      if (++downloaded % 25 === 0) log(`${downloaded} files downloaded.`);
    }
  }

  // Which files are the pack's own is kept before the first one is placed.
  const save = () => {
    writeFileSync(join(work, "record"), `${JSON.stringify(record)}\n`);
    renameSync(join(work, "record"), recordFile);
  };
  save();
  for (const path of Object.keys(old.files)) {
    if (plan.has(path)) continue;
    const file = join(data, path);
    if (kindOf(file) === "file" && ours(path).includes(await hashOfFile(file))) rmSync(file);
    delete record.files[path];
  }
  for (const [staged, path] of place) {
    mkdirSync(join(data, dirname(path)), { recursive: true });
    renameSync(staged, join(data, path));
  }
  for (const [path, file] of plan) {
    if (Object.hasOwn(record.files, path)) record.files[path] = [file.hash];
  }
  record.done = true;
  save();
  log(`installed ${index.name} ${index.versionId}: ${place.length} files placed.`);
  dropWork();
  return lines;
}

// Run by the entrypoint, not imported by a test.
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const { env } = process;
  try {
    const lines = await install({
      data: `${env.OPSCREW_GAME_ROOT ?? ""}/data`,
      pack: env.GAMESRV_MODRINTH_PACK,
      version: env.GAMESRV_MODRINTH_VERSION,
      type: env.TYPE,
      minecraft: env.VERSION,
      fetch,
      log: (line) => console.error(`Modrinth pack: ${line}`),
    });
    console.log(lines.join("\n"));
  } catch (error) {
    console.error(
      `Modrinth pack: ${error instanceof PackError ? error.message : `couldn't install it (${error.code ?? error.name}).`}`,
    );
    process.exitCode = 1;
  }
}
