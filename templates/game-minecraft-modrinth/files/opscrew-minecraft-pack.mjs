// Installs the Modrinth or CurseForge modpack this server is pinned to, before the game starts. The
// templates for both have this same file.
//
// `opscrew-game-entrypoint.sh` runs it as the game's user and exports the lines it prints, which
// tell the image which mod loader the pack needs. Everything else it says goes to the log.
//
// What it refuses, and then the game doesn't start:
// - a pack of another project, Minecraft version or mod loader than the settings say;
// - a file from any host but the source's own: `cdn.modrinth.com`, or CurseForge's two;
// - a file whose hash or size isn't the one named: SHA-512 on Modrinth, SHA-1 or MD5 on CurseForge,
//   which publishes no other;
// - a path outside the data folder, or through a link in it;
// - an older Minecraft version than the one that last saved the server's world.
//
// CurseForge's API needs the member's own key. It goes only to `api.curseforge.com`, in a header, and
// only when there is a pack to install; no message has it.
//
// What it never touches: a file it didn't write itself, or one that changed since. It knows its own
// by the SHA-512 it keeps in `.opscrew-pack.json`, written before the first file is placed. So a
// start that was stopped halfway begins again, and a finished one needs no network. Every download
// is checked before the first file is placed, so a refused pack changes nothing. Until the pack is
// installed, what was downloaded stays in `.opscrew-pack`, so the next start fetches only the rest.
// On a full disk it goes: the server's other apps use the same disk.
//
// When only the owner can solve what stops it, it ends with 78 instead of 1, and the entrypoint may
// wait: Docker starts the container again at once, and each try asks the pack's source again.
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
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
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync, inflateRawSync } from "node:zlib";

const MODRINTH_API = "https://api.modrinth.com/v2";
const MODRINTH_HOSTS = ["cdn.modrinth.com"];
const CURSEFORGE_API = "https://api.curseforge.com/v1";
const CURSEFORGE_HOSTS = ["edge.forgecdn.net", "mediafilez.forgecdn.net"];
const HEADERS = { "user-agent": "opscrew-hub/templates" };
const RECORD = ".opscrew-pack.json";
const WORK = ".opscrew-pack";
const OWNERS_TO_SOLVE = 78;
const MAX_FILE = 1024 ** 3;
const MAX_UNPACKED = 4 * 1024 ** 3;
const TRIES = 4;
const REDIRECTS = 3;
/** How many of a pack's files CurseForge is asked for at once. */
const BATCH = 50;
/** The largest `level.dat` that is read, unpacked. */
const MAX_LEVEL = 256 * 1024 ** 2;
/** How long each kind of hash is, in hexadecimal. */
const HASHES = { sha512: 128, sha1: 40, md5: 32 };

/** Modrinth's name for each loader, the setting's, and what the image reads. */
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

/** A refusal: its message is all the log gets. `later` when trying again may be enough. */
export class PackError extends Error {
  later = false;
}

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

async function hashOfFile(path, algorithm = "sha512") {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * Runs `attempt` again when the network or the pack's source fails, never after a refusal or on a
 * full disk.
 */
async function retried(what, attempt, pause) {
  for (let n = 1; ; n++) {
    try {
      return await attempt();
    } catch (error) {
      if (error instanceof PackError || isFull(error)) throw error;
      if (n === TRIES) {
        const reason = error.cause?.message ?? error.message;
        const refusal = new PackError(`couldn't get ${what}: ${reason}. Start it again later.`);
        refusal.later = true;
        throw refusal;
      }
      await pause(1000 * 2 ** n);
    }
  }
}

/** The JSON `site` answers at `url`; `refused` says what a status means that isn't a failure. */
function ask({ site, url, what, headers = {}, body, refused }, { fetch, pause }) {
  return retried(
    what,
    async () => {
      const answer = await fetch(url, {
        headers: { ...HEADERS, ...headers },
        ...(body && { method: "POST", body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
      if (refused[answer.status]) fail(refused[answer.status]);
      if (!answer.ok) throw new Error(`${site} answered ${answer.status}`);
      return answer.json();
    },
    pause,
  );
}

/** The first of `urls` on one of `hosts`, refused when there is none. */
export function urlOn(hosts, urls, what) {
  for (const text of Array.isArray(urls) ? urls : []) {
    const url = URL.canParse(text) ? new URL(text) : null;
    if (url?.protocol === "https:" && hosts.includes(url.host) && !url.username && !url.password) {
      return url.href;
    }
  }
  return fail(`${what} isn't on ${hosts.join(" or ")}, where this server downloads from.`);
}

/** What `url` answers, followed only to `hosts`. */
async function follow(url, hosts, what, fetch) {
  const signal = AbortSignal.timeout(600_000);
  for (let n = 0; n <= REDIRECTS; n++) {
    const answer = await fetch(url, { headers: HEADERS, redirect: "manual", signal });
    if (answer.status < 300 || answer.status > 399) return answer;
    const to = answer.headers.get("location") ?? "";
    url = urlOn(hosts, URL.canParse(to, url) ? [new URL(to, url).href] : [], what);
  }
  throw new Error("too many redirects");
}

/**
 * Downloads `url` to `to`, refused unless its size and hash are the ones named, and answers with its
 * SHA-512. An earlier start may have left the file there; it is used only when its hash is right.
 */
async function download({ url, hosts, hash: [algorithm, hash], size, what, to }, net) {
  const { fetch, pause, open } = net;
  if (hash?.length !== HASHES[algorithm] || !/^[0-9a-f]+$/.test(hash)) {
    fail(`${what} has no hash to check it by.`);
  }
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE) {
    fail(`${what} has no size, or is over 1 GB.`);
  }
  if (kindOf(to) === "file" && (await hashOfFile(to, algorithm)) === hash) return hashOfFile(to);
  rmSync(to, { recursive: true, force: true });
  return retried(
    what,
    async () => {
      const answer = await follow(url, hosts, what, fetch);
      if (!answer.ok || !answer.body) {
        throw new Error(`${new URL(url).host} answered ${answer.status}`);
      }
      const named = createHash(algorithm);
      const own = createHash("sha512");
      const file = open(to, { flags: "w" });
      const closed = new Promise((done, broken) => file.on("close", done).on("error", broken));
      closed.catch(() => {});
      let got = 0;
      try {
        for await (const chunk of answer.body) {
          got += chunk.length;
          if (got > size) break;
          named.update(chunk);
          own.update(chunk);
          if (!file.write(chunk))
            await Promise.race([new Promise((ok) => file.once("drain", ok)), closed]);
        }
      } finally {
        file.end();
      }
      await closed;
      if (got < size) throw new Error("the download ended early");
      if (got > size || named.digest("hex") !== hash) {
        fail(`${what} isn't the file the pack names: its size or hash differs.`);
      }
      return own.digest("hex");
    },
    pause,
  );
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

/**
 * The Minecraft version that last saved the server's world, from its `level.dat`, or from
 * `level.dat_old`, the one saved before, which the game reads when the first is missing or damaged.
 * Undefined without a world, and when neither names a release this can read.
 */
export function worldVersion(data) {
  return savedBy(join(data, "world", "level.dat")) ?? savedBy(join(data, "world", "level.dat_old"));
}

/**
 * The version a `level.dat` names: the string `Name` in the compound `Version`
 * (https://minecraft.wiki/w/Java_Edition_level_format). Undefined for a file or a version this can't
 * read, such as a snapshot's.
 */
function savedBy(file) {
  if (kindOf(file) !== "file") return undefined;
  let level;
  try {
    level = gunzipSync(readFileSync(file), { maxOutputLength: MAX_LEVEL });
  } catch {
    return undefined;
  }
  // Each tag is its kind, its name's length in two bytes and its name; a string has its own length.
  const version = level.indexOf("\x0a\0\x07Version", 0, "latin1");
  const name = version < 0 ? -1 : level.indexOf("\x08\0\x04Name", version, "latin1");
  if (name < 0 || name + 9 > level.length) return undefined;
  const text = level.toString("latin1", name + 9, name + 9 + level.readUInt16BE(name + 7));
  return /^[0-9]+(\.[0-9]+){1,2}$/.test(text) ? text : undefined;
}

/** Whether Minecraft version `a` is older than `b`. */
function isOlder(a, b) {
  const [left, right] = [a, b].map((version) => version.split(".").map(Number));
  for (let i = 0; i < 3; i++) {
    const [one, other] = [left[i] ?? 0, right[i] ?? 0];
    if (one !== other) return one < other;
  }
  return false;
}

/** Refuses a pack that isn't for the server's Minecraft version and mod loader, or names none. */
function fits({ wants, loader, version }, { type, minecraft }) {
  if (wants !== minecraft) {
    fail(`the pack is for Minecraft ${wants}, but the server's version is set to ${minecraft}.`);
  }
  if (loader.type !== type) {
    fail(`the pack is for ${loader.type}, but the server's mod loader is set to ${type}.`);
  }
  if (!/^[0-9A-Za-z.+-]{1,64}$/.test(version ?? "")) fail("the pack names no loader version.");
  return loader.lines(version);
}

const otherLoader = (names) =>
  fail(
    `the pack needs ${names.join(" and ") || "no mod loader"}; this server runs packs for Fabric, Forge or NeoForge.`,
  );

/** A Modrinth pack's index and what the image needs for its loader. */
function readIndex(files, settings) {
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
  const names = Object.keys(loaders);
  const loader = names.length === 1 && Object.hasOwn(LOADERS, names[0]) ? LOADERS[names[0]] : null;
  if (loader === null) otherLoader(names);
  return { index, lines: fits({ wants, loader, version: loaders[names[0]] }, settings) };
}

/** Adds the settings in the pack's `folder` to `plan`. `log` hears what is left out. */
function addOverrides(plan, files, folder, log) {
  for (const [name, unpack] of files) {
    if (!name.startsWith(`${folder}/`)) continue;
    const path = safePath(name.slice(folder.length + 1));
    if (reserved(path)) log(`left out ${path}: it isn't a pack's to set.`);
    else {
      const bytes = unpack();
      plan.set(path, { unpack, hash: ["sha512", sha512(bytes)], size: bytes.length });
    }
  }
}

/**
 * A pack on Modrinth. A source says what it wants, where its files are, how to find its archive, and
 * what `read` makes of that: the loader's lines, and a plan of every file the pack puts on a server
 * by its path, each a mod with where to download it or bytes from the archive.
 */
function modrinth({ pack, version }) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(pack ?? "")) {
    fail("the Modrinth pack's id or name isn't valid.");
  }
  if (!/^[A-Za-z0-9]{8}$/.test(version ?? "")) {
    fail("the Modrinth version isn't a version id: 8 letters and digits, from the version's page.");
  }
  const get = (path, what, net) => {
    const refused = { 404: `Modrinth has no ${what}. Check the template's settings.` };
    return ask({ site: "Modrinth", url: `${MODRINTH_API}${path}`, what, refused }, net);
  };
  return {
    wanted: [pack, version],
    title: `version ${version} of ${pack} from Modrinth`,
    hosts: MODRINTH_HOSTS,
    async archive(net) {
      const project = await get(`/project/${pack}`, `project ${pack}`, net);
      const release = await get(`/version/${version}`, `version ${version}`, net);
      if (project.project_type !== "modpack") fail(`${pack} isn't a modpack.`);
      if (release.project_id !== project.id) fail(`version ${version} isn't one of ${pack}.`);
      const archives = (release.files ?? []).filter(({ filename }) =>
        filename?.endsWith(".mrpack"),
      );
      const archive = archives.find(({ primary }) => primary) ?? archives[0];
      if (!archive) fail(`version ${version} of ${pack} has no .mrpack file.`);
      return { url: archive.url, hash: ["sha512", archive.hashes?.sha512], size: archive.size };
    },
    async read(files, settings, log) {
      const { index, lines } = readIndex(files, settings);
      const plan = new Map();
      for (const file of index.files) {
        const path = safePath(file?.path);
        if (file.env?.server === "unsupported") continue;
        if (reserved(path)) fail(`the pack downloads a file to ${path}, which isn't a pack's.`);
        const url = urlOn(MODRINTH_HOSTS, file.downloads, path);
        plan.set(path, { url, hash: ["sha512", file.hashes?.sha512], size: file.fileSize });
      }
      // A server's own settings win over those for both.
      addOverrides(plan, files, "overrides", log);
      addOverrides(plan, files, "server-overrides", log);
      return { name: `${index.name} ${index.versionId}`, lines, plan };
    },
  };
}

/** CurseForge's number for the kind of project that is a mod; a pack may list resource packs too. */
const CURSEFORGE_MODS = 6;

/** A mod's hash as CurseForge publishes it: SHA-1 (its `algo` 1), or else MD5 (2). */
function curseforgeHash(hashes) {
  const of = (algo) => hashes?.find((hash) => hash?.algo === algo)?.value?.toLowerCase();
  return of(1) ? ["sha1", of(1)] : ["md5", of(2)];
}

/** Whether CurseForge marks `file` as only for players, as `itzg/mc-image-helper` reads its marks. */
const onlyForPlayers = ({ gameVersions }) =>
  Array.isArray(gameVersions) &&
  gameVersions.includes("Client") &&
  !gameVersions.includes("Server");

/**
 * A pack on CurseForge, by the number of its file. `leaveOut` names mods to skip, by their project's
 * number or name in its address, separated by commas. `known` is the image's own list of mods that
 * stop a server or do nothing on one: `globalExcludes`, `globalForceIncludes` and `modpacks`.
 */
function curseforge({ file: pinned, key, leaveOut, known }) {
  if (!/^[1-9][0-9]{0,9}$/.test(pinned ?? "")) {
    fail("the CurseForge file isn't a number: it's the last part of the file's address.");
  }
  const skip = (leaveOut ?? "").split(",").flatMap((name) => name.trim().toLowerCase() || []);
  if (skip.some((name) => !/^[a-z0-9_-]{1,100}$/.test(name))) {
    fail("the mods to leave out aren't project numbers or names, separated by commas.");
  }
  /** Everything CurseForge answers for `ids`, by its id. */
  const get = async (path, field, ids, what, net) => {
    if (!/^[\x21-\x7e]{1,200}$/.test(key ?? "")) {
      fail("there is no CurseForge API key, or it isn't one. Set the app's CURSEFORGE_API_KEY.");
    }
    const denied =
      "CurseForge refused the API key. Set the app's CURSEFORGE_API_KEY to a valid one.";
    const found = new Map();
    for (let i = 0; i < ids.length; i += BATCH) {
      const answer = await ask(
        {
          site: "CurseForge",
          url: `${CURSEFORGE_API}${path}`,
          what,
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "x-api-key": key,
          },
          body: { [field]: ids.slice(i, i + BATCH) },
          refused: { 401: denied, 403: denied },
        },
        net,
      );
      for (const one of Array.isArray(answer?.data) ? answer.data : []) found.set(one?.id, one);
    }
    return found;
  };
  const filesOf = (ids, what, net) => get("/mods/files", "fileIds", ids, what, net);
  let packProject;
  return {
    wanted: ["curseforge", pinned, ...skip],
    title: `file ${pinned} from CurseForge`,
    hosts: CURSEFORGE_HOSTS,
    async archive(net) {
      const id = Number(pinned);
      const pack = (await filesOf([id], `file ${pinned}`, net)).get(id);
      if (!pack) fail(`CurseForge has no file ${pinned}. Check the template's settings.`);
      if (!pack.downloadUrl) {
        fail(
          "the pack's author allows downloads only on CurseForge itself, so it can't be installed.",
        );
      }
      packProject = pack.modId;
      return { url: pack.downloadUrl, hash: curseforgeHash(pack.hashes), size: pack.fileLength };
    },
    async read(files, settings, log, net) {
      let manifest;
      try {
        manifest = JSON.parse(files.get("manifest.json")().toString("utf8"));
      } catch {
        fail(
          "the pack has no readable manifest.json. Pick the pack's own file, not its server pack.",
        );
      }
      const { manifestType, manifestVersion, minecraft, files: listed } = manifest ?? {};
      if (
        manifestType !== "minecraftModpack" ||
        manifestVersion !== 1 ||
        !Array.isArray(listed) ||
        !Array.isArray(minecraft?.modLoaders)
      ) {
        fail(
          "the pack's manifest.json isn't of the format this server reads (minecraftModpack, 1).",
        );
      }
      const loaders = minecraft.modLoaders.map((loader) => String(loader?.id));
      const [, name, version] = /^(fabric|forge|neoforge)-(.+)$/.exec(loaders[0] ?? "") ?? [];
      if (loaders.length !== 1 || name === undefined) otherLoader(loaders);
      const loader = LOADERS[name === "fabric" ? "fabric-loader" : name];
      const lines = fits({ wants: minecraft.version, loader, version }, settings);

      for (const each of listed) {
        if (!Number.isSafeInteger(each?.projectID) || !Number.isSafeInteger(each.fileID)) {
          fail("the pack's manifest.json names a mod without its numbers.");
        }
      }
      const mods = listed.filter(({ required }) => required !== false);
      const optional = listed.filter(({ required }) => required === false);
      const found = await filesOf(
        mods.map(({ fileID }) => fileID),
        "the pack's files",
        net,
      );
      const ids = [...new Set([packProject, ...listed.map(({ projectID }) => projectID)])];
      const projects = await get("/mods", "modIds", ids, "the pack's mods", net);
      // A name from CurseForge goes to the log and into an address only when it is a plain one.
      const slugOf = (id) => {
        const slug = projects.get(id)?.slug;
        return typeof slug === "string" && /^[a-z0-9_-]{1,100}$/.test(slug) ? slug : undefined;
      };
      const own = known?.modpacks?.[slugOf(packProject)] ?? {};
      const needed = new Set([...(known?.globalForceIncludes ?? []), ...(own.forceIncludes ?? [])]);
      const unfit = new Set([...(known?.globalExcludes ?? []), ...(own.excludes ?? [])]);

      for (const { projectID } of optional) {
        log(
          `left out ${slugOf(projectID) ?? `project ${projectID}`}: the pack says it's optional.`,
        );
      }
      const plan = new Map();
      for (const { projectID, fileID } of mods) {
        const slug = slugOf(projectID);
        const title = slug ?? `project ${projectID}`;
        const file = found.get(fileID);
        if (skip.includes(String(projectID)) || (slug !== undefined && skip.includes(slug))) {
          log(`left out ${title}: the server's settings say so.`);
          continue;
        }
        if (file?.modId !== projectID || !projects.has(projectID)) {
          fail(`CurseForge no longer has a file of the pack: ${title}, file ${fileID}.`);
        }
        if (projects.get(projectID).classId !== CURSEFORGE_MODS) {
          log(`left out ${title}: it isn't a mod.`);
          continue;
        }
        if (!needed.has(slug) && (unfit.has(slug) || onlyForPlayers(file))) {
          log(`left out ${title}: it's only for players.`);
          continue;
        }
        const path = safePath(`mods/${file.fileName}`);
        if (path.split("/").length !== 2) fail(`${title} has a folder in its file's name.`);
        const page = `https://www.curseforge.com/minecraft/mc-mods/${slug ?? projectID}/files/${fileID}`;
        plan.set(path, {
          ...(file.downloadUrl
            ? { url: urlOn(CURSEFORGE_HOSTS, [file.downloadUrl], path) }
            : { byHand: `${title} (${projectID}): ${page}` }),
          hash: curseforgeHash(file.hashes),
          size: file.fileLength,
        });
      }
      const overrides = manifest.overrides ?? "overrides";
      if (typeof overrides !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(overrides)) {
        fail("the pack's manifest.json names no folder of settings this server can read.");
      }
      addOverrides(plan, files, overrides, log);
      return { name: `file ${pinned}`, lines, plan };
    },
  };
}

function readRecord(file) {
  try {
    const record = JSON.parse(readFileSync(file, "utf8"));
    if (typeof record.files === "object" && record.files !== null) return record;
  } catch {}
  return { done: false, files: {} };
}

/** Refuses to put `path` through a link or a file in the server's folder, or over a folder. */
function checkPlace(data, path) {
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join("/");
    if (!["nothing", "folder"].includes(kindOf(join(data, parent)))) {
      fail(`${parent} in the server's folder is a link or a file, so ${path} can't go in it.`);
    }
  }
  const kind = kindOf(join(data, path));
  if (kind !== "nothing" && kind !== "file") fail(`${path} in the server's folder isn't a file.`);
  return kind;
}

/** Fails when the game's user can't put a file at `path`: its nearest folder that is there says so. */
function checkWritable(data, path) {
  let folder = dirname(path);
  while (kindOf(join(data, folder)) === "nothing") folder = dirname(folder);
  accessSync(join(data, folder), constants.W_OK | constants.X_OK);
}

/**
 * Installs the pack into `data` when it isn't there yet, and returns the lines for the image. A
 * CurseForge pack is named by `file`, a Modrinth one by `pack` and `version`.
 */
export async function install(options) {
  const { data } = options;
  // What the pack takes on the disk, in bytes, once it is known.
  const needs = { pack: 0, files: 0 };
  try {
    return await installPack(options, needs);
  } catch (error) {
    if (isFull(error)) {
      rmSync(join(data, WORK), { recursive: true, force: true });
      const size = Math.ceil((needs.pack + needs.files) / 1024 ** 2);
      const room = needs.files > 0 ? `The pack needs about ${size} MB of free space. ` : "";
      fail(
        `the server's disk is full, so the pack's downloads were removed again. ${room}Free some space, then start the server again.`,
      );
    }
    const path = error.dest ?? error.path;
    if (["EACCES", "EPERM"].includes(error.code) && path !== undefined) {
      fail(
        `the game's user isn't allowed to use ${relative(data, path) || "the server's folder"}. That user must be able to read the files in the server's folder and to write in its folders: give it to user ${lstatSync(data).uid}, then start the server again.`,
      );
    }
    throw error;
  }
}

async function installPack(
  { data, type, minecraft, fetch, log, pause = wait, open = createWriteStream, ...pinned },
  needs,
) {
  const source = Object.hasOwn(pinned, "file") ? curseforge(pinned) : modrinth(pinned);
  const saved = worldVersion(data);
  if (saved !== undefined && isOlder(minecraft, saved)) {
    fail(
      `the server's world was last saved by Minecraft ${saved}, and the older ${minecraft} would damage it. Set the Minecraft version to ${saved} or a newer one, with a pack for it, or put back a backup of the world from Minecraft ${minecraft}. Then start the server again.`,
    );
  }
  const recordFile = join(data, RECORD);
  const wanted = JSON.stringify([...source.wanted, type, minecraft]);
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
  const { hosts } = source;
  log(`getting ${source.title}.`);
  const { url, ...archive } = await source.archive(net);
  const zip = join(work, "pack");
  const from = { url: urlOn(hosts, [url], "the pack"), hosts, what: "the pack", to: zip };
  await download({ ...from, ...archive }, net);
  const files = readZip(readFileSync(zip));
  const { name, lines, plan } = await source.read(files, { type, minecraft }, log, net);
  needs.pack = archive.size;

  // Everything is downloaded and checked before anything in the server's folder changes.
  const ours = (path) => (Object.hasOwn(old.files, path) ? old.files[path] : []);
  const isThere = async (path, [algorithm, hash]) =>
    checkPlace(data, path) === "file" && (await hashOfFile(join(data, path), algorithm)) === hash;
  const missing = [];
  const byOwner = new Set();
  for (const [path, { byHand, hash }] of plan) {
    if (byHand === undefined) continue;
    if (!(await isThere(path, hash))) missing.push(byHand);
    // The owner puts it there, so it stays theirs.
    byOwner.add(path);
    plan.delete(path);
  }
  if (missing.length > 0) {
    fail(
      `the authors of ${missing.length} of its mods allow downloads only on CurseForge itself. Download each file there and put it in the server's mods folder, in place of an older file of the same mod. The game's user must be able to read the file, and a new mods folder must belong to that user. Or name the mod in the setting of mods to leave out. Then start the server again.\n${missing.join("\n")}`,
    );
  }
  for (const [path, { size }] of plan) {
    needs.files += Number.isSafeInteger(size) ? size : 0;
    checkPlace(data, path);
    checkWritable(data, path);
  }
  const place = [];
  let downloaded = 0;
  const record = { wanted, lines, done: false, files: { ...old.files } };
  for (const [path, file] of plan) {
    const kind = checkPlace(data, path);
    const there = kind === "file" ? await hashOfFile(join(data, path)) : null;
    const same = await isThere(path, file.hash);
    if (there !== null && !same && !ours(path).includes(there)) {
      log(`kept ${path} as it is on the server: it isn't the pack's, or was changed.`);
      delete record.files[path];
      continue;
    }
    if (same) file.placed = there;
    else {
      // By its place, since a pack may put one file in two.
      const staged = join(work, sha512(path));
      place.push([staged, path]);
      if (file.unpack) {
        rmSync(staged, { recursive: true, force: true });
        writeFileSync(staged, file.unpack());
        file.placed = file.hash[1];
      } else {
        file.placed = await download({ ...file, hosts, what: path, to: staged }, net);
        if (++downloaded % 25 === 0) log(`${downloaded} files downloaded.`);
      }
    }
    record.files[path] = [...new Set([...ours(path), file.placed])];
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
    if (kindOf(file) === "file" && ours(path).includes(await hashOfFile(file))) {
      if (!byOwner.has(path)) rmSync(file);
    }
    delete record.files[path];
  }
  for (const [staged, path] of place) {
    mkdirSync(join(data, dirname(path)), { recursive: true });
    renameSync(staged, join(data, path));
  }
  for (const [path, file] of plan) {
    if (Object.hasOwn(record.files, path)) record.files[path] = [file.placed];
  }
  record.done = true;
  save();
  log(`installed ${name}: ${place.length} files placed.`);
  dropWork();
  return lines;
}

/** The image's own list of CurseForge mods that don't belong on a server, or none. */
function knownMods(root, log) {
  try {
    return JSON.parse(readFileSync(`${root}/image/cf-exclude-include.json`, "utf8"));
  } catch {
    log(
      "couldn't read the image's list of mods that are only for players, so only those CurseForge marks are left out.",
    );
    return {};
  }
}

/**
 * The step as the entrypoint runs it: prints the lines for the image and answers 0, or says why there
 * are none and answers 1, or 78 when only the owner can solve it.
 */
export async function main({ env, fetch, print, say, pause }) {
  const root = env.OPSCREW_GAME_ROOT ?? "";
  const onCurseforge = env.GAMESRV_CURSEFORGE_FILE !== undefined;
  const log = (line) => say(`${onCurseforge ? "CurseForge pack" : "Modrinth pack"}: ${line}`);
  try {
    const lines = await install({
      ...(onCurseforge
        ? {
            file: env.GAMESRV_CURSEFORGE_FILE,
            key: env.CURSEFORGE_API_KEY,
            leaveOut: env.GAMESRV_CURSEFORGE_LEAVE_OUT,
            known: knownMods(root, log),
          }
        : { pack: env.GAMESRV_MODRINTH_PACK, version: env.GAMESRV_MODRINTH_VERSION }),
      data: `${root}/data`,
      type: env.TYPE,
      minecraft: env.VERSION,
      fetch,
      log,
      pause,
    });
    print(lines.join("\n"));
    return 0;
  } catch (error) {
    const known = error instanceof PackError;
    log(known ? error.message : `couldn't install it (${error.code ?? error.name}).`);
    return known && !error.later ? OWNERS_TO_SOLVE : 1;
  }
}

// Run by the entrypoint, not imported by a test.
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const { env } = process;
  process.exitCode = await main({ env, fetch, print: console.log, say: console.error });
}
