// The station page: its owner signs in at /studio/, uploads music and controls what is on the air.
// It runs as the worker `studio`, in a container of its own from the app's image, as the image's
// unprivileged user and with no dependency. HAProxy, in the app's container, sends it only the
// requests under /studio/ (opscrew-haproxy.cfg); no listener's stream ever passes through here.
//
// What it holds: the page's own password, and the secret that Liquidsoap's three handlers ask for
// (template.yaml's `command`). Its command drops every other password before Node starts.
// What it does: adds, lists and deletes audio files in Liquidsoap's two folders, reads what plays,
// skips a track, disconnects the DJ. It runs no command and changes no setting.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  access,
  constants,
  link,
  mkdir,
  statfs as nodeStatfs,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The largest file, the same as template.yaml's `web.maxBodyMb`. */
export const MAX_FILE_BYTES = 500 * 1024 ** 2;
const FOLDERS = ["music", "fallback"];
/** Where an upload grows, beside the two folders: Liquidsoap never reads it. */
const UNFINISHED = ".uploads";
/** With less than this part of the disk, or less than 1 GiB, a deploy takes no snapshot. */
const KEEP_FREE = 0.1;
const KEEP_FREE_BYTES = 1024 ** 3;
/** The most files a list shows; the counts are of all of them. */
const MAX_LISTED = 5000;
const START_BYTES = 64;

const MINUTE = 60_000;
const SESSION_IDLE = 120 * MINUTE;
const SESSION_LENGTH = 12 * 60 * MINUTE;
const MAX_SESSIONS = 50;
const WRONG_PASSWORDS = 10;
const WRONG_WINDOW = 15 * MINUTE;
const MAX_ADDRESSES = 10_000;
/** An upload that sends nothing for this long has ended. */
const UPLOAD_IDLE = MINUTE;
/** Every other request is small, and has to be here within this time. */
const BODY_TIMEOUT = 10_000;
const COOKIE = "__Secure-station";

const PAGE_FILES = {
  "": ["index.html", "text/html; charset=utf-8"],
  "page.css": ["page.css", "text/css; charset=utf-8"],
  "page.js": ["page.js", "text/javascript; charset=utf-8"],
};
const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

const at = (bytes, offset, text) => bytes.toString("latin1", offset, offset + text.length) === text;
/**
 * Whether a file's first bytes are of the kind its name says, by the kinds' own specifications.
 * An MPEG audio frame starts with 11 set bits, then its version and layer: this takes layer III
 * only, so an AAC stream (layer 0) isn't an MP3.
 */
const KINDS = {
  mp3: (b) => at(b, 0, "ID3") || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2),
  ogg: (b) => at(b, 0, "OggS"),
  opus: (b) => at(b, 0, "OggS") && at(b, 28, "OpusHead"),
  flac: (b) => at(b, 0, "fLaC"),
  m4a: (b) => at(b, 4, "ftyp"),
  wav: (b) => at(b, 0, "RIFF") && at(b, 8, "WAVE"),
};
const KIND_NAMES = "MP3, OGG, Opus, FLAC, M4A or WAV";
const kindOf = (name) => {
  const ending = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "";
  return Object.hasOwn(KINDS, ending) ? ending : undefined;
};

/** Why a file can't have this name, or undefined. */
export function fileNameProblem(name) {
  if (typeof name !== "string" || name === "") return "The file has no name.";
  // \p{C}: control and invisible characters, such as those that turn the direction of text.
  if (/[/\\]|\p{C}/u.test(name)) {
    return "The file's name has a slash or an invisible character. Rename the file and try again.";
  }
  if (name.startsWith(".") || name.trim() !== name) {
    return "The file's name starts with a dot, or starts or ends with a space. Rename the file and try again.";
  }
  if (Buffer.byteLength(name) > 200) {
    return "The file's name is too long. Give it a shorter one and try again.";
  }
  if (kindOf(name) === undefined) return `Only ${KIND_NAMES} files can be uploaded.`;
  return undefined;
}

/** Why a file with these first bytes isn't the audio its name says, or undefined. */
export function audioProblem(name, start) {
  const kind = kindOf(name);
  if (kind !== undefined && KINDS[kind](start)) return undefined;
  return `This file isn't ${kind?.toUpperCase() ?? "audio"} inside, whatever its name says. Export it again as ${KIND_NAMES}.`;
}

/** What wrong passwords are counted by: an IPv4 address, or the /64 network of an IPv6 one. */
export function addressKey(address) {
  const v4 = /^(?:::ffff:)?([\d.]+)$/i.exec(address)?.[1];
  if (v4 !== undefined && isIP(v4) === 4) return v4;
  if (isIP(address) !== 6) return "unknown";
  const [before = "", after] = address.toLowerCase().split("%")[0].split("::");
  const groups = (text) => (text ? text.split(":") : []);
  const zeros = after === undefined ? 0 : 8 - groups(before).length - groups(after).length;
  return [...groups(before), ...Array(Math.max(zeros, 0)).fill("0"), ...groups(after ?? "")]
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
    .join(":");
}

const digest = (text) => createHash("sha256").update(text).digest();
/** Compares two secrets in a time that says nothing of either, their lengths included. */
const same = (a, b) => timingSafeEqual(digest(a), digest(b));
const token = () => randomBytes(32).toString("base64url");
/** A name in a log line: quoted, and on that one line. */
const quoted = (name) => JSON.stringify(name);

/** An answer that isn't what was asked for: its status, a code for page.js and a text for people. */
class Refusal extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    Object.assign(this, { status, code, headers });
  }
}

/** Counts wrong passwords per address. What is tried while an address waits isn't counted. */
function createBrake(now) {
  const wrong = new Map();
  const recent = (key) => (wrong.get(key) ?? []).filter((time) => now() - time < WRONG_WINDOW);
  return {
    /** How long the address waits, in ms; 0 when it doesn't. */
    wait(key) {
      const times = recent(key);
      return times.length < WRONG_PASSWORDS ? 0 : times.at(-WRONG_PASSWORDS) + WRONG_WINDOW - now();
    },
    failed(key) {
      const times = [...recent(key), now()];
      wrong.delete(key);
      wrong.set(key, times);
      // The oldest goes first: a Map keeps the order its keys were set in.
      if (wrong.size > MAX_ADDRESSES) wrong.delete(wrong.keys().next().value);
    },
    passed: (key) => wrong.delete(key),
  };
}

/** Sessions, in memory only: a restart, which a new password needs, ends them all. */
function createSessions(now) {
  const sessions = new Map();
  const key = (id) => digest(id).toString("base64");
  return {
    start() {
      const id = token();
      const session = { token: token(), started: now(), used: now() };
      sessions.set(key(id), session);
      if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
      return { id, session };
    },
    find(id) {
      const session = sessions.get(key(id));
      if (session === undefined) return undefined;
      if (now() - session.used > SESSION_IDLE || now() - session.started > SESSION_LENGTH) {
        sessions.delete(key(id));
        return undefined;
      }
      session.used = now();
      return session;
    },
    end: (id) => sessions.delete(key(id)),
  };
}

const cookieOf = (req) =>
  (req.headers.cookie ?? "")
    .split("; ")
    .find((pair) => pair.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
const cookie = (value, seconds) =>
  `${COOKIE}=${value}; Path=/studio/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Strict`;

/** A request's text: at most 4 KB. */
async function readText(req) {
  let text = "";
  for await (const chunk of req.setEncoding("utf8")) {
    text += chunk;
    if (text.length > 4096) throw new Refusal(413, "bad-request", "The request is too long.");
  }
  return text;
}
/** A request's JSON object. One that doesn't end gives its connection back after `timeout` ms. */
async function readJson(req, timeout) {
  if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) {
    throw new Refusal(415, "bad-request", "The request isn't JSON.");
  }
  let timer;
  const late = new Promise((_, reject) => {
    const refusal = new Refusal(408, "slow", "The request took too long to arrive. Try again.");
    timer = setTimeout(reject, timeout, refusal);
  });
  const text = await Promise.race([readText(req), late]).finally(() => clearTimeout(timer));
  try {
    const value = JSON.parse(text);
    if (typeof value === "object" && value !== null) return value;
  } catch {}
  throw new Refusal(400, "bad-request", "The request can't be read.");
}

/**
 * The page's server. `statfs`, `now`, `log` and `bodyTimeout` are for the tests.
 */
export async function createStationPage({
  password = "",
  controlSecret = "",
  root = "/var/lib/liquidsoap",
  playerUrl = "http://liquidsoap:8006",
  icecastUrl = "http://app:8000",
  statfs = nodeStatfs,
  now = Date.now,
  log = console.log,
  bodyTimeout = BODY_TIMEOUT,
}) {
  const brake = createBrake(now);
  const sessions = createSessions(now);
  const pageFiles = new Map();
  for (const [path, [file, type]] of Object.entries(PAGE_FILES)) {
    pageFiles.set(path, { type, body: await readFile(new URL(file, import.meta.url)) });
  }

  /** Makes a folder that is missing, and fails when this program can't write in it. */
  async function prepare(folder) {
    await mkdir(join(root, folder), { recursive: true });
    await access(join(root, folder), constants.W_OK);
  }

  // A killed upload's file is of no use to anyone. A folder made over SSH may belong to another
  // user: the page still starts, and says what to do before an upload.
  try {
    await rm(join(root, UNFINISHED), { recursive: true, force: true });
    for (const folder of [UNFINISHED, ...FOLDERS]) await prepare(folder);
  } catch (error) {
    log(`The music's folder can't be prepared (${error.code}): uploads won't work.`);
  }

  /** What an upload may still take of the disk. */
  async function space() {
    const { bavail, blocks, bsize } = await statfs(root);
    return Math.max(0, bavail * bsize - Math.max(blocks * bsize * KEEP_FREE, KEEP_FREE_BYTES));
  }

  /** The audio files in one of the two folders and below it. No link is followed. */
  async function audioFiles(folder) {
    const found = [];
    const visit = async (path) => {
      for (const entry of await readdir(join(root, folder, path), { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const inner = path === "" ? entry.name : `${path}/${entry.name}`;
        if (entry.isDirectory()) await visit(inner);
        else if (entry.isFile() && kindOf(entry.name) !== undefined) found.push(inner);
      }
    };
    await visit("").catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    return found.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  }

  /** Whether there is nothing to play. A folder that can't be read isn't called empty. */
  async function nothingToPlay() {
    const all = await Promise.all(FOLDERS.map(audioFiles));
    return all.every((files) => files.length === 0);
  }

  function knownFolder(folder) {
    if (!FOLDERS.includes(folder)) {
      throw new Refusal(400, "folder", "Files go into the music or the fallback folder only.");
    }
    return folder;
  }

  const exists = () =>
    new Refusal(409, "exists", "A file with this name is already in this folder.");

  /** Refuses an upload by what is known before its bytes. */
  async function admit({ folder, name, size, replace }) {
    knownFolder(folder);
    const problem = fileNameProblem(name);
    if (problem !== undefined) throw new Refusal(400, "name", problem);
    if (!Number.isSafeInteger(size) || size <= 0) {
      throw new Refusal(411, "empty", "The file is empty.");
    }
    if (size > MAX_FILE_BYTES) {
      throw new Refusal(
        413,
        "too-large",
        `The file is over ${MAX_FILE_BYTES / 1024 ** 2} MB, the most this page takes. Export it at a lower bitrate, or copy it to the server over SSH.`,
      );
    }
    if (size > (await space())) {
      throw new Refusal(
        507,
        "disk",
        "The server's disk is nearly full. Delete some files here first: a tenth of the disk, and at least 1 GB, has to stay free for the station's snapshots.",
      );
    }
    for (const needed of [UNFINISHED, folder]) await prepare(needed);
    if (!replace) {
      const there = await stat(join(root, folder, name)).catch(() => undefined);
      if (there !== undefined) throw exists();
    }
  }

  let uploading = false;
  async function upload(req, params) {
    const folder = params.get("folder");
    const name = params.get("name");
    const replace = params.get("replace") === "1";
    const size = Number(req.headers["content-length"]);
    await admit({ folder, name, size, replace });
    if (uploading) {
      throw new Refusal(409, "busy", "Another upload is still running. Wait until it is done.");
    }
    uploading = true;
    const temporary = join(root, UNFINISHED, `${randomBytes(8).toString("hex")}.part`);
    let file;
    try {
      req.setTimeout(UPLOAD_IDLE, () => req.destroy());
      file = await open(temporary, "wx", 0o644);
      let start = Buffer.alloc(0);
      let checked = false;
      const check = () => {
        const problem = audioProblem(name, start);
        if (problem !== undefined) throw new Refusal(415, "not-audio", problem);
        checked = true;
      };
      // The request stays open after a refusal, so that its answer can still be sent.
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        if (!checked) {
          start = Buffer.concat([start, chunk]).subarray(0, START_BYTES);
          if (start.length === START_BYTES) check();
        }
        for (let from = 0; from < chunk.length; ) {
          from += (await file.write(chunk, from)).bytesWritten;
        }
      }
      if (!checked) check();
      // Liquidsoap runs as another user, so everyone may read the file, whatever the umask.
      await file.chmod(0o644);
      await file.sync();
      await file.close();
      file = undefined;
      const target = join(root, folder, name);
      if (replace) {
        await rename(temporary, target);
      } else {
        // Unlike a rename, a link never replaces a file that came in the meantime.
        await link(temporary, target).catch((error) => {
          throw error.code === "EEXIST" ? exists() : error;
        });
      }
    } finally {
      uploading = false;
      await file?.close();
      await rm(temporary, { force: true });
    }
    log(`Uploaded ${quoted(name)} to ${folder}.`);
    return { path: name, size };
  }

  /** Asks one of Liquidsoap's handlers (template.yaml's `command`). */
  async function player(method, path) {
    const answer = await fetch(`${playerUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${controlSecret}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!answer.ok) throw new Error(`the player answered ${answer.status}`);
    return answer.json();
  }
  async function press(path) {
    try {
      await player("POST", path);
    } catch {
      throw new Refusal(
        502,
        "player",
        "The music player didn't answer. It may be starting: try again in a minute.",
      );
    }
    return {};
  }

  /** The station's listeners on all its mounts, from Icecast's public status; null without one. */
  async function listeners() {
    const answer = await fetch(`${icecastUrl}/status-json.xsl`, {
      signal: AbortSignal.timeout(5000),
    });
    const { source } = (await answer.json()).icestats;
    const sources = source === undefined ? [] : [source].flat();
    return {
      onAir: sources.length > 0,
      listeners: sources.reduce((sum, one) => sum + (Number(one.listeners) || 0), 0),
    };
  }
  async function playing() {
    const text = (value) => (typeof value === "string" ? value.slice(0, 500) : "");
    const track = await player("GET", "/status");
    return {
      player: true,
      title: text(track.title),
      artist: text(track.artist),
      file: text(track.file).split("/").at(-1),
      djInput: track.dj === true,
      djLive: track.live === true,
    };
  }

  const signedIn = {
    "GET now": async () => {
      const [station, track] = await Promise.all([
        listeners().catch(() => ({ onAir: false, listeners: null })),
        playing().catch(() => ({ player: false })),
      ]);
      if (station.onAir) return { ...station, ...track };
      return { ...station, ...track, empty: await nothingToPlay().catch(() => false) };
    },
    "GET files": async (_req, params) => {
      const folder = knownFolder(params.get("folder"));
      const files = [];
      for (const path of await audioFiles(folder)) {
        const found = await stat(join(root, folder, path)).catch(() => undefined);
        if (found !== undefined) files.push({ path, size: found.size });
      }
      return {
        files: files.slice(0, MAX_LISTED),
        total: files.length,
        totalBytes: files.reduce((sum, { size }) => sum + size, 0),
        freeBytes: await space(),
      };
    },
    "POST check": async (req) => {
      const { folder, name, size, start } = await readJson(req, bodyTimeout);
      if (typeof start !== "string") {
        throw new Refusal(400, "bad-request", "The request can't be read.");
      }
      await admit({ folder, name, size, replace: false });
      const problem = audioProblem(name, Buffer.from(start, "base64"));
      if (problem !== undefined) throw new Refusal(415, "not-audio", problem);
      return {};
    },
    "POST files": upload,
    "POST delete": async (req) => {
      const { folder, path } = await readJson(req, bodyTimeout);
      // Only what the list shows can be deleted, so no other path is ever tried.
      if (!(await audioFiles(knownFolder(folder))).includes(path)) {
        throw new Refusal(404, "gone", "This file isn't there any more.");
      }
      await unlink(join(root, folder, path));
      log(`Deleted ${quoted(path)} from ${folder}.`);
      return {};
    },
    "POST skip": () => press("/skip"),
    "POST disconnect-dj": () => press("/disconnect-dj"),
  };

  /** Refuses a change that didn't come from this page: another site's, or a form's. */
  function fromThisPage(req) {
    const site = req.headers["sec-fetch-site"];
    return (
      req.headers.origin === `https://${req.headers.host}` &&
      (site === undefined || site === "same-origin")
    );
  }
  const notThisPage = () =>
    new Refusal(403, "not-this-page", "This didn't come from the station page. Reload the page.");

  async function signIn(req) {
    if (!password) {
      throw new Refusal(
        503,
        "no-password",
        "The page has no password yet. Give STATION_PAGE_PASSWORD a value in the project's vault and deploy again.",
      );
    }
    // Read before the address is looked at, so that guesses sent at the same time all count.
    const given = (await readJson(req, bodyTimeout)).password;
    const key = addressKey(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "");
    const wait = brake.wait(key);
    if (wait > 0) {
      const minutes = Math.ceil(wait / MINUTE);
      throw new Refusal(
        429,
        "wait",
        `Too many wrong passwords from your address. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
        { "retry-after": String(Math.ceil(wait / 1000)) },
      );
    }
    if (typeof given !== "string" || !same(given, password)) {
      brake.failed(key);
      log("A sign-in with a wrong password was refused.");
      throw new Refusal(
        401,
        "wrong-password",
        "That isn't the password. It is STATION_PAGE_PASSWORD in the project's vault.",
      );
    }
    brake.passed(key);
    log("Signed in.");
    return sessions.start();
  }

  async function answer(req, res) {
    const send = (status, body, headers = {}) => {
      res.writeHead(status, {
        ...HEADERS,
        "content-type": "application/json; charset=utf-8",
        ...headers,
      });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    const json = (value, status = 200, headers = {}) =>
      send(status, JSON.stringify(value), headers);
    const plain = { "content-type": "text/plain; charset=utf-8" };

    // The edge says how the visitor came. The cookie is never sent over HTTP in any case.
    if ((req.headers["x-forwarded-proto"] ?? "https") !== "https") {
      return send(403, "Open this page with https:// in front of its address.", plain);
    }
    const { pathname, searchParams } = new URL(req.url ?? "", "http://station");
    if (pathname === "/studio") return send(308, "", { ...plain, location: "/studio/" });
    if (!pathname.startsWith("/studio/")) return send(404, "Not found.", plain);
    const path = pathname.slice("/studio/".length);

    const file = pageFiles.get(path);
    if (file !== undefined && (req.method === "GET" || req.method === "HEAD")) {
      return send(200, file.body, { "content-type": file.type });
    }
    if (!path.startsWith("api/")) return send(404, "Not found.", plain);
    const action = `${req.method} ${path.slice("api/".length)}`;

    const id = cookieOf(req);
    const session = id === undefined ? undefined : sessions.find(id);
    if (action === "GET state") {
      return json(
        session === undefined
          ? { signedIn: false }
          : { signedIn: true, token: session.token, maxFileBytes: MAX_FILE_BYTES },
      );
    }
    if (action === "POST sign-in") {
      if (!fromThisPage(req)) throw notThisPage();
      const started = await signIn(req);
      if (id !== undefined) sessions.end(id);
      return json(
        { signedIn: true, token: started.session.token, maxFileBytes: MAX_FILE_BYTES },
        200,
        { "set-cookie": cookie(started.id, SESSION_LENGTH / 1000) },
      );
    }
    if (session === undefined) {
      throw new Refusal(401, "signed-out", "You are signed out. Sign in again.");
    }
    if (
      req.method !== "GET" &&
      !(fromThisPage(req) && same(req.headers["x-station-token"] ?? "", session.token))
    ) {
      throw notThisPage();
    }
    if (action === "POST sign-out") {
      sessions.end(id);
      return json({}, 200, { "set-cookie": cookie("", 0) });
    }
    if (!Object.hasOwn(signedIn, action)) throw new Refusal(404, "unknown", "Not found.");
    const value = await signedIn[action](req, searchParams);
    return json(value, action === "POST files" ? 201 : 200);
  }

  /** What a failure looks like to the page: never the system's own text. */
  function refusalOf(error) {
    if (error instanceof Refusal) return error;
    if (error.code === "EACCES") {
      return new Refusal(
        409,
        "not-writable",
        "This folder belongs to another user on the server, because it was made over SSH. The guide, docs/radio.md in the OpsCrew templates, has the one command that hands it over.",
      );
    }
    if (["EPERM", "EROFS"].includes(error.code)) {
      return new Refusal(
        409,
        "not-writable",
        "The server doesn't allow this change to the station's files. Its disk may be read-only: check the server.",
      );
    }
    if (["ENOSPC", "EDQUOT"].includes(error.code)) {
      return new Refusal(507, "disk", "The server's disk is full. Delete some files here first.");
    }
    log(`A request failed: ${quoted(String(error.code ?? error.name))}.`);
    return new Refusal(500, "failed", "Something went wrong on the server. Try again.");
  }

  const server = createServer((req, res) => {
    answer(req, res).catch((error) => {
      // An upload that was cut has nobody to answer.
      if (req.destroyed && !req.complete) return;
      if (res.headersSent) return void res.destroy();
      const { status, code, message, headers } = refusalOf(error);
      res.writeHead(status, {
        ...HEADERS,
        "content-type": "application/json; charset=utf-8",
        connection: "close",
        ...headers,
      });
      res.end(JSON.stringify({ code, message }));
      req.resume();
    });
  });
  // An upload may take as long as it keeps sending (UPLOAD_IDLE); a request's headers may not.
  server.requestTimeout = 0;
  server.headersTimeout = 15_000;
  server.maxConnections = 100;
  return server;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { STATION_PAGE_PASSWORD, STATION_CONTROL_SECRET } = process.env;
  const server = await createStationPage({
    password: STATION_PAGE_PASSWORD,
    controlSecret: STATION_CONTROL_SECRET,
  });
  server.listen(8090, () => console.log("The station page is ready at /studio/."));
  // An upload that a stop cuts removes its file itself, then nothing keeps the process.
  process.on("SIGTERM", () => {
    server.close();
    server.closeAllConnections();
  });
}
