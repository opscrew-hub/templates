import { randomBytes } from "node:crypto";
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
import { createServer, type IncomingMessage, request, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

/** What the page's program exports: plain JavaScript, which the image runs as it is. */
interface StationPage {
  MAX_FILE_BYTES: number;
  addressKey(address: string): string;
  audioProblem(name: string, start: Buffer): string | undefined;
  fileNameProblem(name: string): string | undefined;
  createStationPage(options: {
    password?: string;
    controlSecret?: string;
    root?: string;
    playerUrl?: string;
    icecastUrl?: string;
    statfs?: () => Promise<{ bavail: number; blocks: number; bsize: number }>;
    now?: () => number;
    log?: (line: string) => void;
    bodyTimeout?: number;
  }): Promise<Server>;
}
const program: StationPage = await import(
  new URL("./files/station-page/server.mjs", import.meta.url).href
);
const { addressKey, audioProblem, createStationPage, fileNameProblem, MAX_FILE_BYTES } = program;

const HOST = "radio.example.com";
const GIB = 1024 ** 3;
const tmp = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "station-page-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** The first bytes of each kind of file, and enough after them to be a file. */
const START = {
  mp3: Buffer.from([0xff, 0xfb, 0x90, 0x64]),
  id3: Buffer.from("ID3\u0004\0\0\0\0\0\0", "latin1"),
  ogg: Buffer.from("OggS\0\u0002", "latin1"),
  opus: Buffer.concat([Buffer.from("OggS"), Buffer.alloc(24), Buffer.from("OpusHead")]),
  flac: Buffer.from("fLaC"),
  m4a: Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from("ftypM4A ")]),
  wav: Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt ")]),
};
const audio = (start: Buffer = START.mp3, size = 4000) =>
  Buffer.concat([start, Buffer.alloc(size - start.length, 1)]);

interface Answer {
  status: number;
  headers: IncomingMessage["headers"];
  text: string;
  // biome-ignore lint/suspicious/noExplicitAny: each test reads the fields it expects
  json: any;
}

let runs = 0;
let root: string;
let password: string;
let controlSecret: string;
let page: Server;
let port: number;
let now: number;
let disk: { bavail: number; blocks: number; bsize: number };
let logs: string[];
let player: Server;
let icecast: Server;
/** What the player's stand-in got, and what it answers. */
let playerCalls: string[];
let playing: Record<string, unknown>;
let playerUp: boolean;

const listen = async (server: Server) => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
};
const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

function call(
  method: string,
  path: string,
  o: { headers?: Record<string, string | undefined>; body?: Buffer | string } = {},
): Promise<Answer> {
  const given = {
    host: HOST,
    "x-forwarded-proto": "https",
    "x-forwarded-for": "203.0.113.9",
    ...o.headers,
  };
  const headers = Object.fromEntries(
    Object.entries(given).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  if (o.body !== undefined) headers["content-length"] ??= String(Buffer.byteLength(o.body));
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        text += chunk;
      });
      res.on("end", () => {
        const isJson = String(res.headers["content-type"]).startsWith("application/json");
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          text,
          json: isJson ? JSON.parse(text) : undefined,
        });
      });
    });
    req.on("error", reject);
    req.end(o.body);
  });
}

const signIn = (given: string, headers: Record<string, string | undefined> = {}) =>
  call("POST", "/studio/api/sign-in", {
    headers: { origin: `https://${HOST}`, "content-type": "application/json", ...headers },
    body: JSON.stringify({ password: given }),
  });

/** Signs in and gives the headers a signed-in page sends. */
async function session(): Promise<Record<string, string>> {
  const answer = await signIn(password);
  expect(answer.status).toBe(200);
  const cookie = String(answer.headers["set-cookie"]).split(";")[0] ?? "";
  return { cookie, origin: `https://${HOST}`, "x-station-token": answer.json.token };
}
const upload = (
  headers: Record<string, string | undefined>,
  name: string,
  body: Buffer,
  { folder = "music", replace = false } = {},
) =>
  call(
    "POST",
    `/studio/api/files?folder=${folder}&name=${encodeURIComponent(name)}${replace ? "&replace=1" : ""}`,
    { headers, body },
  );
const files = (folder = "music") => readdirSync(join(root, folder)).sort();
const unfinished = () => readdirSync(join(root, ".uploads"));

beforeEach(async () => {
  root = join(tmp, `run-${runs++}`);
  mkdirSync(root);
  password = randomBytes(12).toString("hex");
  controlSecret = randomBytes(12).toString("hex");
  now = Date.parse("2027-01-01T00:00:00Z");
  disk = { bavail: 90, blocks: 100, bsize: GIB };
  logs = [];
  playerCalls = [];
  playerUp = true;
  playing = { title: "A song", artist: "A band", file: "", live: false, dj: false };
  player = createServer((req, res) => {
    playerCalls.push(`${req.method} ${req.url} ${req.headers.authorization}`);
    if (!playerUp) return void req.socket.destroy();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(playing));
  });
  icecast = createServer((_req, res) => {
    res.end(
      JSON.stringify({
        icestats: { source: { listenurl: `http://${HOST}:8000/radio.mp3`, listeners: 7 } },
      }),
    );
  });
  page = await createStationPage({
    password,
    controlSecret,
    root,
    playerUrl: `http://127.0.0.1:${await listen(player)}`,
    icecastUrl: `http://127.0.0.1:${await listen(icecast)}`,
    now: () => now,
    statfs: async () => disk,
    log: (line: string) => logs.push(line),
    bodyTimeout: 1000,
  });
  port = await listen(page);
});
afterEach(async () => {
  await Promise.all([page, player, icecast].map(close));
});

describe("the station page's rules", () => {
  it("takes only plain file names with an audio ending", () => {
    for (const name of [
      "song.mp3",
      "Größe & Maß (live) #1.FLAC",
      "夜.ogg",
      `<b>"it's".opus`,
      "a: b.wav",
      `${"x".repeat(196)}.m4a`,
    ]) {
      expect(fileNameProblem(name), name).toBeUndefined();
    }
    for (const name of [
      "",
      ".mp3",
      ".hidden.mp3",
      "../song.mp3",
      "a/b.mp3",
      "a\\b.mp3",
      "a\nb.mp3",
      "a\u0000.mp3",
      "a\u202egnp.mp3",
      " song.mp3",
      "song.mp3 ",
      "song.php",
      "song.mp3.html",
      "song",
      "list.m3u",
      `${"x".repeat(197)}.mp3`,
      `${"夜".repeat(70)}.mp3`,
    ]) {
      expect(fileNameProblem(name), JSON.stringify(name)).toEqual(expect.any(String));
    }
  });

  it("tells audio by its first bytes, and that they fit the name", () => {
    const good: [string, Buffer][] = [
      ["a.mp3", START.mp3],
      ["a.mp3", START.id3],
      ["a.ogg", START.ogg],
      ["a.ogg", START.opus],
      ["a.opus", START.opus],
      ["a.flac", START.flac],
      ["a.m4a", START.m4a],
      ["a.wav", START.wav],
    ];
    for (const [name, start] of good) {
      expect(audioProblem(name, audio(start)), name).toBeUndefined();
    }
    const bad: [string, Buffer][] = [
      ["a.mp3", Buffer.from("<!doctype html><script>")],
      ["a.mp3", Buffer.from("#!/bin/sh\n")],
      ["a.mp3", Buffer.from([0xff, 0xf1, 0x50, 0x80])],
      ["a.mp3", START.wav],
      ["a.opus", START.ogg],
      ["a.wav", Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("AVI LIST")])],
      ["a.flac", Buffer.from("fLa")],
      ["a.mp3", Buffer.alloc(0)],
    ];
    for (const [name, start] of bad) {
      expect(audioProblem(name, start), name).toEqual(expect.any(String));
    }
  });

  it("counts an IPv4 address by itself and an IPv6 one with its network", () => {
    expect(addressKey("203.0.113.9")).toBe("203.0.113.9");
    expect(addressKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(addressKey("2001:db8:1:2::5")).toBe(addressKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd"));
    expect(addressKey("2001:db8:1:2::5")).not.toBe(addressKey("2001:db8:1:3::5"));
    expect(addressKey("2001:db8::5")).toBe(addressKey("2001:db8:0:0:1::"));
    expect(addressKey("nonsense")).toBe("unknown");
  });
});

describe("the station page", () => {
  it("serves its page under a strict policy, with no inline script and nothing from elsewhere", async () => {
    const answer = await call("GET", "/studio/");
    expect(answer.status).toBe(200);
    expect(answer.headers["content-security-policy"]).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
    );
    expect(answer.headers).toMatchObject({
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
    expect(answer.text).not.toMatch(/<script(?![^>]*\bsrc=)|<style|\son\w+=|\sstyle=/i);
    expect(
      answer.text.match(/(?:src|href)="[^"]*"/g)?.filter((a) => /"(?:\w+:)?\/\//.test(a)),
    ).toEqual([
      'href="https://github.com/opscrew-hub/templates/blob/main/docs/radio.md#the-station-page"',
    ]);
    for (const [path, type] of [
      ["page.js", "text/javascript"],
      ["page.css", "text/css"],
    ]) {
      const asset = await call("GET", `/studio/${path}`);
      expect(asset.status).toBe(200);
      expect(asset.headers["content-type"]).toContain(type);
    }
    const script = await call("GET", "/studio/page.js");
    expect(script.text).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/,
    );
    expect((await call("GET", "/studio")).headers.location).toBe("/studio/");
    expect((await call("GET", "/studio/server.mjs")).status).toBe(404);
    expect((await call("GET", "/studio/../../etc/passwd")).status).toBe(404);
    expect((await call("GET", "/studio/%2e%2e/server.mjs")).status).toBe(404);
  });

  it("answers nothing over plain HTTP", async () => {
    const answer = await call("GET", "/studio/", { headers: { "x-forwarded-proto": "http" } });
    expect(answer.status).toBe(403);
    expect(answer.text).toContain("https://");
    expect((await signIn(password, { "x-forwarded-proto": "http" })).status).toBe(403);
  });

  it("refuses everything without a session", async () => {
    expect((await call("GET", "/studio/api/state")).json).toEqual({ signedIn: false });
    for (const [method, path] of [
      ["GET", "/studio/api/now"],
      ["GET", "/studio/api/files?folder=music"],
      ["POST", "/studio/api/files?folder=music&name=a.mp3"],
      ["POST", "/studio/api/check"],
      ["POST", "/studio/api/delete"],
      ["POST", "/studio/api/skip"],
      ["POST", "/studio/api/disconnect-dj"],
    ] as const) {
      const answer = await call(method, path, {
        headers: { origin: `https://${HOST}` },
        ...(method === "POST" && { body: audio() }),
      });
      expect([answer.status, answer.json.code], path).toEqual([401, "signed-out"]);
    }
    expect(playerCalls).toEqual([]);
    expect(files()).toEqual([]);
  });

  it("says that it isn't set up when it has no password, and takes no empty one", async () => {
    const bare = await createStationPage({ password: "", controlSecret, root, log: () => {} });
    await close(page);
    page = bare;
    port = await listen(bare);
    const answer = await signIn("");
    expect(answer.status).toBe(503);
    expect(answer.json.message).toContain("STATION_PAGE_PASSWORD");
  });

  it("signs in with a cookie only this page gets, and out again", async () => {
    const answer = await signIn(password);
    expect(String(answer.headers["set-cookie"])).toMatch(
      /^__Secure-station=[\w-]{43}; Path=\/studio\/; Max-Age=43200; Secure; HttpOnly; SameSite=Strict$/,
    );
    const headers = await session();
    expect((await call("GET", "/studio/api/state", { headers })).json).toMatchObject({
      signedIn: true,
      maxFileBytes: MAX_FILE_BYTES,
    });
    const out = await call("POST", "/studio/api/sign-out", { headers, body: "" });
    expect(String(out.headers["set-cookie"])).toContain("Max-Age=0");
    expect((await call("GET", "/studio/api/state", { headers })).json).toEqual({ signedIn: false });
  });

  it("ends a session after 2 hours without use, and after 12 in any case", async () => {
    const HOUR = 3_600_000;
    const idle = await session();
    now += 2 * HOUR + 1;
    expect((await call("GET", "/studio/api/files?folder=music", { headers: idle })).status).toBe(
      401,
    );
    const used = await session();
    for (let hour = 0; hour < 12; hour++) {
      now += HOUR - 1;
      expect((await call("GET", "/studio/api/state", { headers: used })).json.signedIn).toBe(true);
    }
    now += 13;
    expect((await call("GET", "/studio/api/state", { headers: used })).json.signedIn).toBe(false);
  });

  it("knows no session of an earlier start, so a new password signs everyone out", async () => {
    const headers = await session();
    await close(page);
    const another = randomBytes(16).toString("hex");
    page = await createStationPage({ password: another, controlSecret, root, log: () => {} });
    port = await listen(page);
    expect((await call("GET", "/studio/api/state", { headers })).json).toEqual({ signedIn: false });
  });

  it("lets sign-ins that never finish keep nobody else out for long", async () => {
    const answers: string[] = [];
    const sockets = Array.from({ length: page.maxConnections }, () => {
      const socket = connect(port, "127.0.0.1");
      socket.on("error", () => {});
      socket.on("data", (data) => answers.push(String(data)));
      socket.write(
        `POST /studio/api/sign-in HTTP/1.1\r\nHost: ${HOST}\r\nOrigin: https://${HOST}\r\nX-Forwarded-Proto: https\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{`,
      );
      return socket;
    });
    try {
      const open = () => new Promise<number>((done) => page.getConnections((_, n) => done(n)));
      await expect.poll(open).toBe(page.maxConnections);
      await expect(signIn(password)).rejects.toThrow();
      await expect.poll(open, { timeout: 5000 }).toBe(0);
      expect((await signIn(password)).status).toBe(200);
      expect(answers).toHaveLength(page.maxConnections);
      for (const answer of answers) expect(answer).toMatch(/^HTTP\/1\.1 408 .*"code":"slow"/s);
      expect(logs).toEqual(["Signed in."]);
    } finally {
      for (const socket of sockets) socket.destroy();
    }
  });

  it("counts guesses that arrive at the same time", async () => {
    const statuses = await Promise.all(
      Array.from({ length: 30 }, async () => (await signIn("wrong")).status),
    );
    expect(statuses.filter((status) => status === 401)).toHaveLength(10);
    expect(statuses.filter((status) => status === 429)).toHaveLength(20);
  });

  it("brakes wrong passwords per address, for 15 minutes, and never the other addresses", async () => {
    for (let i = 0; i < 10; i++) expect((await signIn("wrong")).status).toBe(401);
    const braked = await signIn(password);
    expect(braked.status).toBe(429);
    expect(braked.headers["retry-after"]).toBe("900");
    expect(braked.json.message).toContain("15 minutes");
    // What is tried meanwhile doesn't make it longer.
    now += 14 * 60_000;
    expect((await signIn("wrong")).status).toBe(429);
    expect((await signIn(password, { "x-forwarded-for": "203.0.113.10" })).status).toBe(200);
    now += 60_001;
    expect((await signIn(password)).status).toBe(200);
    // The right password clears the count.
    for (let i = 0; i < 9; i++) await signIn("wrong");
    expect((await signIn(password)).status).toBe(200);
    expect((await signIn("wrong")).status).toBe(401);
  });

  it("refuses a change from another site, without the page's token or without an origin", async () => {
    const headers = await session();
    const attempts: Record<string, string | undefined>[] = [
      { ...headers, origin: "https://evil.example.com" },
      { ...headers, origin: "null" },
      { ...headers, origin: undefined },
      { ...headers, origin: `http://${HOST}` },
      { ...headers, "x-station-token": undefined },
      { ...headers, "x-station-token": controlSecret },
      { ...headers, "sec-fetch-site": "cross-site" },
    ];
    for (const attempt of attempts) {
      const answer = await call("POST", "/studio/api/skip", { headers: attempt, body: "" });
      expect([answer.status, answer.json.code]).toEqual([403, "not-this-page"]);
      expect((await upload(attempt, "a.mp3", audio())).status).toBe(403);
    }
    expect((await signIn(password, { origin: "https://evil.example.com" })).status).toBe(403);
    expect((await signIn(password, { "content-type": "text/plain" })).status).toBe(415);
    expect(playerCalls).toEqual([]);
    expect(files()).toEqual([]);
  });

  it("stores an upload whole, readable by the player, and leaves nothing else", async () => {
    const headers = await session();
    const body = audio(START.mp3, 300_000);
    const answer = await upload(headers, "Größe & 'x'.mp3", body);
    expect([answer.status, answer.json]).toEqual([201, { path: "Größe & 'x'.mp3", size: 300_000 }]);
    expect(readFileSync(join(root, "music", "Größe & 'x'.mp3")).equals(body)).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(join(root, "music", "Größe & 'x'.mp3")).mode & 0o777).toBe(0o644);
    }
    expect(unfinished()).toEqual([]);
    expect((await upload(headers, "b.ogg", audio(START.ogg), { folder: "fallback" })).status).toBe(
      201,
    );
    expect(files("fallback")).toEqual(["b.ogg"]);
    expect((await upload(headers, "b.ogg", audio(START.ogg), { folder: ".uploads" })).status).toBe(
      400,
    );
    expect((await upload(headers, "b.ogg", audio(START.ogg), { folder: "../music" })).status).toBe(
      400,
    );
  });

  it("asks before it overwrites a file", async () => {
    const headers = await session();
    await upload(headers, "a.mp3", audio());
    const again = await upload(headers, "a.mp3", audio(START.id3, 5000));
    expect([again.status, again.json.code]).toEqual([409, "exists"]);
    expect(statSync(join(root, "music", "a.mp3")).size).toBe(4000);
    expect((await upload(headers, "a.mp3", audio(START.id3, 5000), { replace: true })).status).toBe(
      201,
    );
    expect(statSync(join(root, "music", "a.mp3")).size).toBe(5000);
    expect(unfinished()).toEqual([]);
  });

  it("refuses what isn't audio, what has a bad name, and what is too large", async () => {
    const headers = await session();
    const html = await upload(
      headers,
      "a.mp3",
      Buffer.from("<script>alert(1)</script>".repeat(20)),
    );
    expect([html.status, html.json.code]).toEqual([415, "not-audio"]);
    expect((await upload(headers, "../../a.mp3", audio())).json.code).toBe("name");
    expect((await upload(headers, "a.sh", audio())).json.code).toBe("name");
    const large = await call("POST", "/studio/api/files?folder=music&name=a.mp3", {
      headers: { ...headers, "content-length": String(MAX_FILE_BYTES + 1), expect: "100-continue" },
    }).catch(() => undefined);
    expect(large?.status).toBe(413);
    expect(files()).toEqual([]);
    expect(unfinished()).toEqual([]);
  });

  it("keeps 10% of the disk free, and at least 1 GiB", async () => {
    const headers = await session();
    disk = { bavail: 10, blocks: 100, bsize: GIB };
    const full = await upload(headers, "a.mp3", audio());
    expect([full.status, full.json.code]).toEqual([507, "disk"]);
    disk = { bavail: 11, blocks: 100, bsize: GIB };
    expect((await upload(headers, "a.mp3", audio())).status).toBe(201);
    disk = { bavail: 1024, blocks: 5000, bsize: 1024 ** 2 };
    expect((await upload(headers, "b.mp3", audio())).status).toBe(507);
    expect(files()).toEqual(["a.mp3"]);
  });

  it("leaves nothing behind when an upload is cut in the middle", async () => {
    const headers = await session();
    const socket = connect(port, "127.0.0.1");
    socket.write(
      `POST /studio/api/files?folder=music&name=cut.mp3 HTTP/1.1\r\nHost: ${HOST}\r\nX-Forwarded-Proto: https\r\n${Object.entries(
        headers,
      )
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join("")}Content-Length: 100000\r\n\r\n`,
    );
    socket.write(audio(START.mp3, 50_000));
    await expect.poll(unfinished).toHaveLength(1);
    // One upload at a time: a second one is told so.
    expect((await upload(headers, "b.mp3", audio())).json.code).toBe("busy");
    socket.destroy();
    await expect.poll(unfinished).toEqual([]);
    expect(files()).toEqual([]);
    expect((await upload(headers, "b.mp3", audio())).status).toBe(201);
  });

  it("clears what a killed start left of an upload", async () => {
    writeFileSync(join(root, ".uploads", "left.part"), "x");
    await createStationPage({ password, controlSecret, root, log: () => {} });
    expect(unfinished()).toEqual([]);
  });

  it("says before an upload what would stop it", async () => {
    const headers = await session();
    writeFileSync(join(root, "music", "a.mp3"), audio());
    const check = async (o: Record<string, unknown>) => {
      const given = {
        folder: "music",
        name: "b.mp3",
        size: 4000,
        start: audio().toString("base64", 0, 64),
        ...o,
      };
      const answer = await call("POST", "/studio/api/check", {
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(given),
      });
      return answer.json.code ?? answer.status;
    };
    expect(await check({})).toBe(200);
    expect(await check({ name: "a.mp3" })).toBe("exists");
    expect(await check({ name: "a.exe" })).toBe("name");
    expect(await check({ size: MAX_FILE_BYTES + 1 })).toBe("too-large");
    expect(await check({ size: 0 })).toBe("empty");
    expect(await check({ start: Buffer.from("hello world").toString("base64") })).toBe("not-audio");
    expect(await check({ folder: "etc" })).toBe("folder");
    expect(await check({ start: 5 })).toBe("bad-request");
  });

  it("lists the audio of a folder with its subfolders, and deletes only what it lists", async () => {
    const headers = await session();
    mkdirSync(join(root, "music", "Album"));
    writeFileSync(join(root, "music", "Album", "1.mp3"), audio());
    writeFileSync(join(root, "music", "z.flac"), audio(START.flac, 10));
    writeFileSync(join(root, "music", "cover.jpg"), "x");
    writeFileSync(join(root, "music", ".hidden.mp3"), "x");
    writeFileSync(join(root, "secret.mp3"), "x");
    let linked = true;
    try {
      symlinkSync(join(root, "secret.mp3"), join(root, "music", "link.mp3"));
    } catch {
      linked = false; // Windows without the right to make links.
    }
    const answer = await call("GET", "/studio/api/files?folder=music", { headers });
    expect(answer.json).toEqual({
      files: [
        { path: "Album/1.mp3", size: 4000 },
        { path: "z.flac", size: 10 },
      ],
      total: 2,
      totalBytes: 4010,
      freeBytes: 80 * GIB,
    });
    const remove = async (path: unknown, folder = "music") =>
      (
        await call("POST", "/studio/api/delete", {
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ folder, path }),
        })
      ).status;
    for (const path of ["../secret.mp3", "cover.jpg", "Album", "", 7, "Album/../../secret.mp3"]) {
      expect(await remove(path), String(path)).toBe(404);
    }
    if (linked) expect(await remove("link.mp3")).toBe(404);
    expect(existsSync(join(root, "secret.mp3"))).toBe(true);
    expect(await remove("Album/1.mp3")).toBe(200);
    expect(existsSync(join(root, "music", "Album", "1.mp3"))).toBe(false);
    expect(await remove("Album/1.mp3")).toBe(404);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "says what to do about a folder that belongs to another user",
    async () => {
      const headers = await session();
      chmodSync(join(root, "music"), 0o555);
      // Before the upload, so that nobody sends 500 MB for nothing; and at the upload itself.
      const before = await call("POST", "/studio/api/check", {
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          folder: "music",
          name: "a.mp3",
          size: 4000,
          start: audio().toString("base64", 0, 64),
        }),
      });
      const answer = await upload(headers, "a.mp3", audio());
      chmodSync(join(root, "music"), 0o755);
      for (const refused of [before, answer]) {
        expect([refused.status, refused.json.code]).toEqual([409, "not-writable"]);
        expect(refused.json.message).toContain("made over SSH");
        expect(refused.json.message).toContain("docs/radio.md");
      }
      expect(unfinished()).toEqual([]);
      // Handed over, it works without a restart.
      expect((await upload(headers, "a.mp3", audio())).status).toBe(201);
    },
  );

  it("makes a folder that is missing, also after its start", async () => {
    const headers = await session();
    for (const folder of [".uploads", "music"]) rmSync(join(root, folder), { recursive: true });
    expect((await upload(headers, "a.mp3", audio())).status).toBe(201);
    expect(files()).toEqual(["a.mp3"]);
  });

  it("blames SSH only for a folder of another user, not for a disk that takes no change", async () => {
    const headers = await session();
    const refused = async (code: string) => {
      disk = {
        get bavail(): number {
          throw Object.assign(new Error(code), { code });
        },
        blocks: 100,
        bsize: GIB,
      };
      return (await upload(headers, "a.mp3", audio())).json;
    };
    expect((await refused("EACCES")).message).toContain("SSH");
    for (const code of ["EPERM", "EROFS"]) {
      const { code: given, message } = await refused(code);
      expect(given, code).toBe("not-writable");
      expect(message, code).not.toContain("SSH");
      expect(message, code).toContain("disk");
    }
  });

  it("shows what plays, the listeners and the DJ", async () => {
    const headers = await session();
    const shown = async () => (await call("GET", "/studio/api/now", { headers })).json;
    playing = {
      title: "<img src=x>",
      artist: "",
      file: `${root}/music/x.mp3`,
      live: false,
      dj: false,
    };
    expect(await shown()).toEqual({
      onAir: true,
      listeners: 7,
      player: true,
      title: "<img src=x>",
      artist: "",
      file: "x.mp3",
      djInput: false,
      djLive: false,
    });
    playing = { ...playing, live: true, dj: true };
    expect(await shown()).toMatchObject({ djInput: true, djLive: true });
    expect(new Set(playerCalls)).toEqual(new Set([`GET /status Bearer ${controlSecret}`]));
    playerUp = false;
    await close(icecast);
    // Off the air, it also says whether there is anything to play.
    const off = { onAir: false, listeners: null, player: false };
    expect(await shown()).toEqual({ ...off, empty: true });
    writeFileSync(join(root, "music", "notes.txt"), "x");
    expect(await shown()).toEqual({ ...off, empty: true });
    writeFileSync(join(root, "fallback", "a.mp3"), audio());
    expect(await shown()).toEqual({ ...off, empty: false });
  });

  it("skips a track and disconnects the DJ, and says so when the player doesn't answer", async () => {
    const headers = await session();
    const press = (what: string) => call("POST", `/studio/api/${what}`, { headers, body: "" });
    expect((await press("skip")).status).toBe(200);
    expect((await press("disconnect-dj")).status).toBe(200);
    expect(playerCalls).toEqual([
      `POST /skip Bearer ${controlSecret}`,
      `POST /disconnect-dj Bearer ${controlSecret}`,
    ]);
    playerUp = false;
    const down = await press("skip");
    expect([down.status, down.json.code]).toEqual([502, "player"]);
  });

  it("puts no secret in an answer or in its log, and no line break of a file name", async () => {
    const headers = await session();
    const answers = [
      await signIn("wrong"),
      await call("GET", "/studio/api/state", { headers }),
      await call("GET", "/studio/api/now", { headers }),
      await upload(headers, "a.mp3", audio()),
    ];
    const told = JSON.stringify(answers.map(({ text, headers: h }) => [text, h])) + logs.join("\n");
    for (const secret of [password, controlSecret]) expect(told).not.toContain(secret);
    expect(logs.join("\n")).not.toContain(headers.cookie?.split("=")[1] ?? "cookie");
    expect(logs).toContain('Uploaded "a.mp3" to music.');
    for (const line of logs) expect(line).not.toMatch(/[\r\n]/);
  });
});
