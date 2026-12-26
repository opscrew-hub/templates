#!/usr/bin/env node
/**
 * OpsCrew's game agent for GameSrv, built into this one file with Rolldown; don't edit it by hand.
 * It reads a game server's state, build, player count, mod install records and console and posts
 * them to GameSrv on the OpsCrew dashboard with the project's game agent token. It only reads, and
 * only calls out.
 *
 * Run it with Node.js 22.18 or later: `node opscrew-game-agent.mjs`. Its settings come from the
 * environment: GAMESRV_URL, GAMESRV_AGENT_TOKEN, GAMESRV_SERVER_ID, GAMESRV_RUNTIME,
 * GAMESRV_DATA_DIR, GAMESRV_INSTANCE, GAMESRV_QUERY_PROTOCOL, GAMESRV_QUERY_PORT,
 * GAMESRV_PING_PORT and GAMESRV_QUERY_HOST.
 */
import { createSocket } from "node:dgram";
import { constants } from "node:fs";
import { lstat, open, readFile, readdir, readlink, realpath } from "node:fs/promises";
import { Socket } from "node:net";
import { setTimeout } from "node:timers/promises";
// src/a2s.ts
const SIMPLE = [
	255,
	255,
	255,
	255
];
const QUERY = "Source Engine Query";
const S2C_CHALLENGE = 65;
const INFO_SOURCE = 73;
const INFO_GOLDSOURCE = 109;
const A2S_TIMEOUT_MS = 2e3;
function infoRequest(challenge) {
	const body = [
		...SIMPLE,
		84,
		...new TextEncoder().encode(QUERY),
		0
	];
	return Uint8Array.from(challenge ? [...body, ...challenge.subarray(0, 4)] : body);
}
function parseReply(message) {
	if (message.length < 5 || SIMPLE.some((byte, i) => message[i] !== byte)) return null;
	const header = message[4];
	if (header === S2C_CHALLENGE) return message.length >= 9 ? {
		kind: "challenge",
		challenge: message.slice(5, 9)
	} : null;
	let at = 5;
	const skipString = () => {
		const end = message.indexOf(0, at);
		if (end < 0) return false;
		at = end + 1;
		return true;
	};
	if (header === INFO_SOURCE) {
		at += 1;
		for (let i = 0; i < 4; i++) if (!skipString()) return null;
		at += 2;
	} else if (header === INFO_GOLDSOURCE) {
		for (let i = 0; i < 5; i++) if (!skipString()) return null;
	} else return null;
	const players = message[at];
	const maxPlayers = message[at + 1];
	if (players === void 0 || maxPlayers === void 0) return null;
	return {
		kind: "info",
		info: {
			players,
			maxPlayers
		}
	};
}
async function queryOnce(deps, host, port) {
	const socket = deps.udp();
	const replies = [];
	let failed = false;
	let wake = null;
	socket.onMessage((message) => {
		replies.push(message);
		wake?.();
	});
	socket.onError(() => {
		failed = true;
		wake?.();
	});
	const next = async () => {
		const waiting = new Promise((resolve) => {
			wake = resolve;
		});
		if (replies.length === 0 && !failed) await Promise.race([waiting, deps.after(A2S_TIMEOUT_MS)]);
		wake = null;
		const reply = replies.shift();
		if (failed || !reply) return { kind: "retry" };
		return {
			kind: "reply",
			reply: parseReply(reply)
		};
	};
	try {
		await socket.connect(port, host);
		socket.send(infoRequest());
		let res = await next();
		if (res.kind === "retry") return { kind: "retry" };
		if (res.reply?.kind === "challenge") {
			socket.send(infoRequest(res.reply.challenge));
			res = await next();
			if (res.kind === "retry") return { kind: "retry" };
		}
		return res.reply?.kind === "info" ? {
			kind: "info",
			info: res.reply.info
		} : { kind: "invalid" };
	} catch {
		return { kind: "retry" };
	} finally {
		socket.close();
	}
}
async function queryInfo(deps, host, port) {
	const first = await queryOnce(deps, host, port);
	if (first.kind === "info") return first.info;
	if (first.kind === "invalid") return null;
	const second = await queryOnce(deps, host, port);
	return second.kind === "info" ? second.info : null;
}
function hasPathTraversal(path) {
	return path.includes("\0") || /(^|[\\/])\.\.([\\/]|$)/.test(path);
}
function sepOf(path) {
	return !path.startsWith("/") && path.includes("\\") ? "\\" : "/";
}
function trimSep(path, sep) {
	if (path === sep) return path;
	let end = path.length;
	while (end > 1 && path[end - 1] === sep) end -= 1;
	return path.slice(0, end);
}
function isInsideRoot(root, real) {
	const sep = sepOf(root);
	const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
	return real.startsWith(prefix);
}
function relativeSegments(base, target) {
	const sep = sepOf(base);
	const normBase = trimSep(base, sep);
	const normTarget = trimSep(target, sep);
	if (normTarget === normBase) return [];
	const prefix = normBase.endsWith(sep) ? normBase : `${normBase}${sep}`;
	if (!normTarget.startsWith(prefix)) return null;
	return normTarget.slice(prefix.length).split(/[\\/]/).filter(Boolean);
}
var Files = class {
	fs;
	dataDir;
	warn;
	warned = new Set();
	constructor(fs, dataDir, warn) {
		this.fs = fs;
		this.dataDir = dataDir;
		this.warn = warn;
	}
	async listConfined(dir) {
		const skip = () => {
			this.once(dir, `Skipped ${dir}: it isn't a folder inside ${this.dataDir}.`);
			return null;
		};
		if (hasPathTraversal(dir)) return skip();
		const segments = relativeSegments(this.dataDir, dir);
		if (!segments) return skip();
		const [root, real] = await Promise.all([this.fs.realpath(this.dataDir), this.fs.realpath(dir)]);
		if (!root) return null;
		if (!real) return (await this.fs.lstat(dir))?.isSymbolicLink ? skip() : null;
		if (real !== root && !isInsideRoot(root, real)) return skip();
		const walked = await this.walkNoSymlinks(root, segments);
		if (!walked || walked.expectedPath !== real || !walked.stat.isDirectory) return skip();
		let entries;
		if (this.fs.openDir) {
			const dirHandle = await this.fs.openDir(real);
			if (!dirHandle) return skip();
			try {
				const openedPath = await dirHandle.resolvedPath();
				if (!openedPath || openedPath !== real || openedPath !== root && !isInsideRoot(root, openedPath)) return skip();
				entries = await dirHandle.list();
			} finally {
				await dirHandle.close().catch(() => {});
			}
		} else entries = await this.fs.list(real);
		if (!entries) return null;
		const [postReal, postStat] = await Promise.all([this.fs.realpath(dir), this.fs.lstat(real)]);
		if (postReal !== real || !postStat || postStat.isSymbolicLink || !postStat.isDirectory || postStat.dev !== walked.stat.dev || postStat.ino !== walked.stat.ino) return skip();
		return entries;
	}
	async openConfined(path) {
		const skip = () => {
			this.once(path, `Skipped ${path}: it isn't a regular file inside ${this.dataDir}.`);
			return null;
		};
		if (hasPathTraversal(path)) return skip();
		const segments = relativeSegments(this.dataDir, path);
		if (!segments || segments.length === 0) return skip();
		const [root, real] = await Promise.all([this.fs.realpath(this.dataDir), this.fs.realpath(path)]);
		if (!root) return null;
		if (!real) return (await this.fs.lstat(path))?.isSymbolicLink ? skip() : null;
		if (!isInsideRoot(root, real)) return skip();
		const walked = await this.walkNoSymlinks(root, segments);
		if (!walked || walked.expectedPath !== real || !walked.stat.isFile) return skip();
		let handle = null;
		try {
			handle = await this.fs.open(real);
			if (!handle) return skip();
			if (handle.resolvedPath) {
				const openedPath = await handle.resolvedPath();
				if (!openedPath || openedPath !== real) {
					await handle.close();
					return skip();
				}
			}
			const opened = await handle.stat();
			if (!opened.isFile || opened.dev !== walked.stat.dev || opened.ino !== walked.stat.ino) {
				await handle.close();
				return skip();
			}
			const [postReal, postStat] = await Promise.all([this.fs.realpath(path), this.fs.lstat(real)]);
			if (postReal !== real || !postStat || postStat.isSymbolicLink || postStat.dev !== opened.dev || postStat.ino !== opened.ino) {
				await handle.close();
				return skip();
			}
			return handle;
		} catch {
			await handle?.close().catch(() => {});
			return skip();
		}
	}
	async readConfined(path, max) {
		return (await this.readConfinedFile(path, max))?.text ?? null;
	}
	async readConfinedFile(path, max) {
		const handle = await this.openConfined(path);
		if (!handle) return null;
		try {
			const { size, mtimeMs } = await handle.stat();
			if (size > max) {
				this.once(path, `Skipped ${path}: it is larger than ${max / 1024} KB.`);
				return null;
			}
			return {
				text: new TextDecoder().decode(await handle.read(0, max)),
				mtimeMs
			};
		} finally {
			await handle.close();
		}
	}
	async modifiedAt(path) {
		const handle = await this.openConfined(path);
		if (!handle) return null;
		try {
			return (await handle.stat()).mtimeMs;
		} finally {
			await handle.close();
		}
	}
	async walkNoSymlinks(root, segments) {
		const sep = sepOf(root);
		let current = trimSep(root, sep);
		if (segments.length === 0) {
			const info = await this.fs.lstat(current);
			if (!info || info.isSymbolicLink) return null;
			return {
				expectedPath: current,
				stat: info
			};
		}
		let lastInfo = null;
		for (const segment of segments) {
			current = current.endsWith(sep) ? `${current}${segment}` : `${current}${sep}${segment}`;
			const info = await this.fs.lstat(current);
			if (!info || info.isSymbolicLink) return null;
			lastInfo = info;
		}
		return lastInfo ? {
			expectedPath: current,
			stat: lastInfo
		} : null;
	}
	once(path, message) {
		if (this.warned.has(path)) return;
		this.warned.add(path);
		this.warn(message);
	}
};
// src/mods.ts
const MAX_MODS_RECORD = 1024;
const SHA256 = /^[0-9a-f]{64}$/;
async function readMods(files, dataDir, redact) {
	const mods = {};
	const [appliedHash = ""] = (await files.readConfined(`${dataDir}/.opscrew-mods-applied`, 1024))?.split("\n") ?? [];
	if (SHA256.test(appliedHash)) mods.applied = appliedHash;
	const failed = await files.readConfinedFile(`${dataDir}/.opscrew-mods-failed`, MAX_MODS_RECORD);
	const [failedHash = "", reason = ""] = failed?.text.split("\n") ?? [];
	const at = failed ? new Date(failed.mtimeMs).toISOString() : "";
	if (failed && SHA256.test(failedHash) && /^\d{4}-/.test(at)) mods.failed = {
		sha256: failedHash,
		reason: redact(reason).slice(0, 300).replace(/[\uD800-\uDBFF]$/, ""),
		at
	};
	return mods.applied || mods.failed ? mods : null;
}
// src/slp.ts
const SLP_TIMEOUT_MS = 2e3;
const MAX_VARINT_BYTES = 5;
const MAX_RESPONSE = 98310;
const MAX_PLAYERS = 1e4;
const MAX_VERSION$1 = 80;
function varInt(value) {
	const out = [];
	let rest = value >>> 0;
	do {
		const low = rest & 127;
		rest >>>= 7;
		out.push(rest === 0 ? low : low | 128);
	} while (rest !== 0);
	return out;
}
function statusRequest(host, port) {
	const address = new TextEncoder().encode(host);
	const handshake = [
		0,
		...varInt(-1),
		...varInt(address.length),
		...address,
		port >> 8 & 255,
		port & 255,
		1
	];
	return Uint8Array.from([
		...varInt(handshake.length),
		...handshake,
		1,
		0
	]);
}
function readVarInt(data, at) {
	let value = 0;
	for (let i = 0; i < MAX_VARINT_BYTES; i++) {
		const byte = data[at + i];
		if (byte === void 0) return { kind: "more" };
		value |= (byte & 127) << 7 * i;
		if ((byte & 128) === 0) return {
			kind: "ok",
			value,
			next: at + i + 1
		};
	}
	return { kind: "invalid" };
}
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value) => Number.isInteger(value) && value >= 0 && value <= MAX_PLAYERS;
function statusOf(json) {
	const status = {};
	const players = isObject(json.players) ? json.players : {};
	if (isCount(players.online) && isCount(players.max)) status.players = {
		online: players.online,
		max: players.max
	};
	const name = isObject(json.version) ? json.version.name : void 0;
	if (typeof name === "string") {
		const version = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
		if (version) status.version = version.slice(0, MAX_VERSION$1);
	}
	return status;
}
function parseResponse(data) {
	const length = readVarInt(data, 0);
	if (length.kind !== "ok") return length;
	if (length.value < 1 || length.value > 98305) return { kind: "invalid" };
	const end = length.next + length.value;
	if (data.length < end) return { kind: "more" };
	const packet = data.subarray(length.next, end);
	const id = readVarInt(packet, 0);
	if (id.kind !== "ok" || id.value !== 0) return { kind: "invalid" };
	const size = readVarInt(packet, id.next);
	if (size.kind !== "ok" || size.value < 0 || size.next + size.value !== packet.length) return { kind: "invalid" };
	let json;
	try {
		json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(packet.subarray(size.next)));
	} catch {
		return { kind: "invalid" };
	}
	return isObject(json) ? {
		kind: "status",
		status: statusOf(json)
	} : { kind: "invalid" };
}
async function queryStatus(deps, host, port) {
	const socket = deps.tcp();
	const received = new Uint8Array(MAX_RESPONSE);
	let length = 0;
	let parsed = { kind: "more" };
	let finish = () => {};
	const finished = new Promise((resolve) => {
		finish = resolve;
	});
	socket.onData((chunk) => {
		if (parsed.kind !== "more") return;
		if (length + chunk.length > 98310) parsed = { kind: "invalid" };
		else {
			received.set(chunk, length);
			length += chunk.length;
			parsed = parseResponse(received.subarray(0, length));
		}
		if (parsed.kind !== "more") finish();
	});
	socket.onClose(finish);
	try {
		const exchange = socket.connect(port, host).then(() => {
			socket.write(statusRequest(host, port));
			return finished;
		});
		await Promise.race([exchange, deps.after(SLP_TIMEOUT_MS)]);
	} catch {
		return null;
	} finally {
		socket.close();
	}
	return parsed.kind === "status" ? parsed.status : null;
}
// src/status.ts
const AGENT_RUNTIMES = ["docker", "linuxgsm"];
const CONTROL_DIR = "/opscrew-control";
const MAX_UPDATE_ID_FILE = 1024;
const BUILD = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CRASH_AFTER_MS = 9e4;
function bootTimeFrom(procStat) {
	const seconds = /^btime (\d{1,12})$/m.exec(procStat)?.[1];
	return seconds === void 0 ? null : Number(seconds) * 1e3;
}
async function readState(files, control, source, now, bootAt = null) {
	if (!source.instance) return "unknown";
	if (await updatePending(files, control, source.dataDir)) return "updating";
	const lockDir = `${source.dataDir}/lgsm/lock`;
	const locks = await files.listConfined(lockDir);
	if (!locks) return "unknown";
	const startingLock = `${source.instance}-starting.lock`;
	if (locks.includes(startingLock) && await files.modifiedAt(`${lockDir}/${startingLock}`) !== null) return "starting";
	const startedLock = `${source.instance}-started.lock`;
	let startedAt = locks.includes(startedLock) ? await files.modifiedAt(`${lockDir}/${startedLock}`) : null;
	if (startedAt === null && source.runtime === "linuxgsm") {
		const bareMetalLock = `${source.instance}.lock`;
		if (locks.includes(bareMetalLock)) startedAt = await files.modifiedAt(`${lockDir}/${bareMetalLock}`);
	}
	if (startedAt === null) return "stopped";
	if (source.runtime === "linuxgsm" && bootAt !== null && startedAt < bootAt) return "unknown";
	const aliveAt = await files.modifiedAt(`${source.dataDir}/.opscrew-alive`);
	if (aliveAt === null && source.runtime === "linuxgsm") return "running";
	const quiet = (at) => now - at > CRASH_AFTER_MS;
	return quiet(startedAt) && quiet(aliveAt ?? -1e400) ? "crashed" : "running";
}
async function updatePending(files, control, dataDir) {
	const requested = await idIn(control, `${CONTROL_DIR}/update-request`);
	if (requested === null) return false;
	return requested !== await readUpdateApplied(files, dataDir);
}
async function idIn(files, path) {
	const id = (await files.readConfined(path, MAX_UPDATE_ID_FILE))?.replace(/\n+$/, "");
	return id !== void 0 && REQUEST_ID.test(id) ? id : null;
}
function readUpdateApplied(files, dataDir) {
	return idIn(files, `${dataDir}/.opscrew-update-applied`);
}
async function readBuild(files, dataDir) {
	const dir = `${dataDir}/serverfiles/steamapps`;
	const manifests = (await files.listConfined(dir) ?? []).filter((name) => /^appmanifest_\d+\.acf$/.test(name));
	const steam = async () => {
		if (manifests[0] === void 0) return null;
		const text = await files.readConfined(`${dir}/${manifests[0]}`, 65536) ?? "";
		return /"buildid"\s+"(\d{1,20})"/.exec(text)?.[1] ?? null;
	};
	const written = async () => {
		const line = (await files.readConfined(`${dataDir}/opscrew-build.txt`, 256))?.replace(/\r?\n$/, "") ?? "";
		return BUILD.test(line) ? line : null;
	};
	return manifests.length > 1 ? await written() ?? await steam() : await steam() ?? await written();
}
// src/tail.ts
const MAX_LINE = 4096;
const MAX_READ = 1048576;
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b[@-_]/g;
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f]/g;
function cleanLine(raw) {
	return raw.replace(ANSI, "").replace(CONTROL, "");
}
var ConsoleTail = class {
	handle = null;
	identity = null;
	offset = 0;
	partial = "";
	decoder = new TextDecoder();
	first = true;
	files;
	path;
	constructor(files, path) {
		this.files = files;
		this.path = path;
	}
	async read() {
		const lines = [];
		if (!this.handle) {
			const first = this.first;
			this.first = false;
			const handle = await this.files.openConfined(this.path);
			if (!handle) return lines;
			const info = await handle.stat();
			if (info.dev === "" || info.ino === "") {
				await handle.close();
				return lines;
			}
			this.handle = handle;
			this.identity = `${info.dev}:${info.ino}`;
			this.offset = first ? info.size : 0;
		}
		const { size } = await this.handle.stat();
		if (size < this.offset) {
			this.offset = 0;
			this.partial = "";
			this.decoder = new TextDecoder();
		}
		if (size > this.offset) {
			const chunk = await this.handle.read(this.offset, Math.min(size - this.offset, MAX_READ));
			this.offset += chunk.length;
			this.collect(this.decoder.decode(chunk, { stream: true }), lines);
		}
		if (this.offset >= size) {
			const current = await this.files.fs.lstat(this.path);
			if ((current && !current.isSymbolicLink ? `${current.dev}:${current.ino}` : null) !== this.identity) {
				if (this.partial) lines.push(cleanLine(this.partial));
				await this.close();
			}
		}
		return lines.filter((line) => line.length > 0);
	}
	async close() {
		await this.handle?.close();
		this.handle = null;
		this.identity = null;
		this.offset = 0;
		this.partial = "";
		this.decoder = new TextDecoder();
	}
	collect(text, lines) {
		const parts = (this.partial + text).split("\n");
		this.partial = parts.pop() ?? "";
		for (const part of parts) lines.push(cleanLine(part));
		if (this.partial.length > 65536) {
			lines.push(cleanLine(this.partial));
			this.partial = "";
		}
	}
};
const HEARTBEAT_MS = 3e4;
const CONSOLE_MS = 1e3;
const MAX_QUEUE = 1e3;
const MAX_VERSION = 80;
const ALLOWED_QUERY_HOSTS = [
	"app",
	"127.0.0.1",
	"::1"
];
const QUERY_PROTOCOLS = [
	"a2s",
	"slp",
	"none"
];
const ENV_PREFIX = "GAMESRV";
function configFrom(env) {
	const need = (name) => {
		const value = env[name]?.trim();
		if (!value) throw new Error(`${name} is not set. Set it in the game's worker settings and restart it.`);
		return value;
	};
	const url = need(`${ENV_PREFIX}_URL`).replace(/\/+$/, "");
	const parsed = URL.canParse(url) ? new URL(url) : null;
	const local = parsed?.hostname === "localhost" || parsed?.hostname === "127.0.0.1";
	if (!parsed || !(parsed.protocol === "https:" || local && parsed.protocol === "http:")) throw new Error(`${ENV_PREFIX}_URL must be an https:// address of GameSrv's agent routes.`);
	const serverId = need(`${ENV_PREFIX}_SERVER_ID`);
	if (!/^[0-9a-f-]{36}$/i.test(serverId)) throw new Error(`${ENV_PREFIX}_SERVER_ID must be the game server's id from GameSrv.`);
	const runtimeRaw = env[`${ENV_PREFIX}_RUNTIME`]?.trim() || "docker";
	if (!AGENT_RUNTIMES.includes(runtimeRaw)) throw new Error(`${ENV_PREFIX}_RUNTIME must be docker or linuxgsm.`);
	const runtime = runtimeRaw;
	const protocolRaw = env[`${ENV_PREFIX}_QUERY_PROTOCOL`]?.trim() || null;
	if (protocolRaw !== null && !QUERY_PROTOCOLS.includes(protocolRaw)) throw new Error(`${ENV_PREFIX}_QUERY_PROTOCOL must be a2s, slp, or none.`);
	const queryProtocol = protocolRaw;
	const portFrom = (name) => {
		const text = env[name]?.trim();
		const port = text ? Number(text) : null;
		if (port !== null && !(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error(`${name} must be a port number between 1 and 65535.`);
		return port;
	};
	const queryPort = portFrom(`${ENV_PREFIX}_QUERY_PORT`);
	const pingPort = portFrom(`${ENV_PREFIX}_PING_PORT`);
	const instance = env[`${ENV_PREFIX}_INSTANCE`]?.trim() || env.GAMESERVER?.trim() || null;
	if (instance && !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(instance)) throw new Error(`${ENV_PREFIX}_INSTANCE must be LinuxGSM's instance name, such as vhserver.`);
	const defaultQueryHost = runtime === "linuxgsm" ? "127.0.0.1" : "app";
	const queryHostRaw = env[`${ENV_PREFIX}_QUERY_HOST`]?.trim() || defaultQueryHost;
	if (!ALLOWED_QUERY_HOSTS.includes(queryHostRaw)) throw new Error(`${ENV_PREFIX}_QUERY_HOST must be app, 127.0.0.1, or ::1.`);
	const rawDataDir = env[`${ENV_PREFIX}_DATA_DIR`]?.trim() || "/data";
	if (hasPathTraversal(rawDataDir)) throw new Error(`${ENV_PREFIX}_DATA_DIR must not contain ".." or NUL characters.`);
	if (runtime === "linuxgsm" && !rawDataDir.startsWith("/")) throw new Error(`${ENV_PREFIX}_DATA_DIR must be an absolute path when ${ENV_PREFIX}_RUNTIME is linuxgsm.`);
	const dataDir = rawDataDir.replace(/\/+$/, "") || "/";
	return {
		url,
		token: need(`${ENV_PREFIX}_AGENT_TOKEN`),
		serverId,
		runtime,
		dataDir,
		instance,
		queryHost: queryHostRaw,
		queryPort,
		pingPort,
		queryProtocol
	};
}
function createAgent(config, deps, redact) {
	const files = new Files(deps.fs, config.dataDir, deps.log);
	const control = new Files(deps.fs, CONTROL_DIR, deps.log);
	const tail = config.instance ? new ConsoleTail(files, `${config.dataDir}/log/console/${config.instance}-console.log`) : null;
	let queue = [];
	let dropped = 0;
	let lastBatchAt = Number.NEGATIVE_INFINITY;
	let lastProblem = "";
	const report = (problem) => {
		if (problem && problem !== lastProblem) deps.log(problem);
		lastProblem = problem;
	};
	const messageOf = async (answer) => {
		try {
			const message = JSON.parse(await answer.text())?.message;
			return typeof message === "string" ? redact(message).slice(0, 300) : "";
		} catch {
			return "";
		}
	};
	const post = async (kind, body) => {
		try {
			const answer = await deps.fetch(`${config.url}/agent/servers/${config.serverId}/${kind}`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${config.token}`,
					"content-type": "application/json"
				},
				body: JSON.stringify(body),
				redirect: "error"
			});
			const { status } = answer;
			if (status >= 400 && status < 500) {
				const message = await messageOf(answer);
				const says = message ? ` GameSrv says: ${message}` : "";
				report(status === 401 ? `GameSrv refused the agent's token. GAMESRV_AGENT_TOKEN must be the game agent token the OpsCrew dashboard makes when the project is created from a game template.${says}` : `GameSrv answered ${status}; the agent keeps trying.${says}`);
				return false;
			}
			await answer.body?.cancel().catch(() => {});
			if (status >= 200 && status < 300) {
				report("");
				return true;
			}
			report(`GameSrv answered ${status}; the agent keeps trying.`);
		} catch {
			report("GameSrv could not be reached; the agent keeps trying.");
		}
		return false;
	};
	const heartbeat = async () => {
		const body = {
			v: 1,
			type: "heartbeat",
			status: await readState(files, control, config, deps.now(), await deps.bootAt())
		};
		const build = await readBuild(files, config.dataDir);
		if (build) body.gameVersion = build;
		if (config.instance && config.runtime === "docker") body.updateApplied = await readUpdateApplied(files, config.dataDir);
		const mods = await readMods(files, config.dataDir, redact);
		if (mods) body.mods = mods;
		const protocol = config.queryProtocol ?? null;
		if (protocol === "none") {
			await post("heartbeat", body);
			return;
		}
		if ((protocol === "a2s" || protocol === null) && config.queryPort !== null && config.queryPort !== null) {
			const info = await queryInfo(deps, config.queryHost, config.queryPort);
			if (info) {
				body.playersOnline = info.players;
				body.playersMax = info.maxPlayers;
			}
		}
		const slpPort = protocol === "slp" ? config.pingPort ?? config.queryPort : protocol === null && !config.instance ? config.pingPort : null;
		if (slpPort !== null) {
			const answer = await queryStatus(deps, config.queryHost, slpPort);
			if (answer) {
				if (!config.instance || body.status === "unknown") body.status = "running";
				const compared = build !== null && body.updateApplied !== void 0;
				if (answer.version && !compared) body.gameVersion = redact(answer.version).slice(0, MAX_VERSION);
				if (answer.players) {
					body.playersOnline = answer.players.online;
					body.playersMax = answer.players.max;
				}
			}
		}
		await post("heartbeat", body);
	};
	const consoleTick = async () => {
		if (!tail) return;
		const ts = new Date(deps.now()).toISOString();
		for (const line of await tail.read()) queue.push({
			ts,
			line: redact(line).slice(0, MAX_LINE)
		});
		if (queue.length > 1e3) {
			dropped += queue.length - MAX_QUEUE;
			queue = queue.slice(-1e3);
		}
		if (queue.length === 0 || deps.now() - lastBatchAt < 1e3) return;
		let bytes = 0;
		let count = 0;
		for (const { line } of queue) {
			if (count === 200 || count > 0 && bytes + line.length > 65536) break;
			bytes += line.length;
			count += 1;
		}
		const lines = queue.slice(0, count);
		lastBatchAt = deps.now();
		if (await post("console", {
			v: 1,
			type: "console",
			lines,
			dropped
		})) {
			queue = queue.slice(count);
			dropped = 0;
		}
	};
	const run = async (signal) => {
		let nextHeartbeat = Number.NEGATIVE_INFINITY;
		while (!signal.aborted) {
			if (deps.now() >= nextHeartbeat) {
				nextHeartbeat = deps.now() + HEARTBEAT_MS;
				await heartbeat();
			}
			await consoleTick();
			await deps.sleep(CONSOLE_MS);
		}
		await tail?.close();
	};
	return {
		heartbeat,
		consoleTick,
		run
	};
}
// ../schemas/src/vendor/templates/secrets.ts
const SHAPES = [
	{
		shape: "a private key",
		pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g
	},
	{
		shape: "a GitHub token",
		pattern: /\b(?:gh[opsur]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g
	},
	{
		shape: "a GitLab token",
		pattern: /\bglpat-[A-Za-z0-9_-]{20,}/g
	},
	{
		shape: "a Slack token",
		pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g
	},
	{
		shape: "a Slack webhook address",
		pattern: /https:\/\/hooks\.slack\.com\/services\/T[A-Za-z0-9]+\/B[A-Za-z0-9]+\/[A-Za-z0-9]+/g
	},
	{
		shape: "an AWS access key",
		pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g
	},
	{
		shape: "a Google API key",
		pattern: /\bAIza[0-9A-Za-z_-]{35}/g
	},
	{
		shape: "a Stripe secret key",
		pattern: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{10,}/g
	},
	{
		shape: "an npm token",
		pattern: /\bnpm_[A-Za-z0-9]{36}/g
	},
	{
		shape: "an Azure DevOps token",
		pattern: /(?<![A-Za-z0-9])[A-Za-z0-9]{76}AZDO[A-Za-z0-9]{4}(?![A-Za-z0-9])/g
	},
	{
		shape: "a Bitbucket Cloud token",
		pattern: /(?<![A-Za-z0-9_+/-])ATCTT[A-Za-z0-9_=:-]{20,}(?![A-Za-z0-9_-])/g
	},
	{
		shape: "an `sk-` API key",
		pattern: /\bsk-[A-Za-z0-9_-]*[A-Za-z0-9]{20}/g
	}
];
const PASSWORD_SHAPE = "a password assignment";
const CREDENTIAL_SHAPE = "a credential assignment";
function identifierWords(name) {
	return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== "");
}
const PASSWORD_WORD = /^(?:pass(?:word|wd|phrase|file|code|key)?|pw\d*)$/;
const NON_CREDENTIAL_PASS = /^(?:by|com|sur|tres)pass$/;
const PASSWORD_SUFFIX = /pass(?:word|wd|phrase|file|code|key)?$/;
const OTHER_CREDENTIAL_WORD = /^(?:secrets?|tokens?|credentials?|creds?)$/;
const CREDENTIAL_KEY_PREFIX = /^(?:api|app|auth|access|admin|client|db|encrypt(?:ion)?|gpg|hmac|jwt|licen[cs]e|master|pass|pgp|priv(?:ate)?|secret|server|service|session|sign(?:ing)?|ssh|ssl|tls|token|webhook)$/;
const OTHER_CREDENTIAL_SUFFIX = /(?:secrets?|tokens?|credentials?|(?:api|app|auth|access|admin|client|db|encrypt(?:ion)?|gpg|hmac|jwt|licen[cs]e|master|pass|pgp|priv(?:ate)?|secret|server|service|session|sign(?:ing)?|ssh|ssl|tls|token|webhook)keys?)$/;
function credentialWordKind(word) {
	if (NON_CREDENTIAL_PASS.test(word)) return void 0;
	if (PASSWORD_WORD.test(word) || PASSWORD_SUFFIX.test(word)) return "password";
	if (word === "key" || word === "keys" || OTHER_CREDENTIAL_WORD.test(word) || OTHER_CREDENTIAL_SUFFIX.test(word)) return "credential";
}
function isCredentialName(name) {
	return identifierWords(name).some((word) => credentialWordKind(word) !== void 0);
}
function assignmentCredentialKind(key) {
	if (!isCredentialName(key)) return void 0;
	const words = identifierWords(key);
	const last = words[words.length - 1];
	if (last === void 0) return void 0;
	const kind = credentialWordKind(last);
	if (kind === void 0) return void 0;
	if (last === "key" || last === "keys") {
		const prev = words[words.length - 2];
		if (prev === void 0) return void 0;
		if (!CREDENTIAL_KEY_PREFIX.test(prev) && credentialWordKind(prev) === void 0) return;
	}
	return kind;
}
const BARE = `[^\\s"'#;,|>]+`;
const ASSIGNMENT_PATTERNS = [
	{ pattern: /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)["']?[ \t]*(?:=>|:=|=|:)[ \t]*(?:"([^"]*)"|'([^']*)')/gi },
	{ pattern: /\([ \t]*["']?([A-Za-z0-9_.-]+)["']?[ \t]*,[ \t]*(?:"([^"]*)"|'([^']*)')/gi },
	{ pattern: /["']([A-Za-z0-9_.-]+)["'][ \t]*,[ \t]*(?:"([^"]*)"|'([^']*)')[ \t]*\)/gi },
	{
		passwordOnly: true,
		valueInLookahead: true,
		pattern: /["']([A-Za-z0-9_.-]+)["'](?=[ \t]*,[ \t]*(?:"([^"]*)"|'([^']*)'))/gi
	},
	{ pattern: new RegExp(`(?:^[ \\t]*(?:(?:export|env|arg)[ \\t]+|-[ \\t]+)?|--)([A-Za-z0-9_.-]+)[ \\t]*[:=][ \\t]*(${BARE})(?=\\s|$)`, "gi") },
	{
		dockerfileEnvOnly: true,
		pattern: new RegExp(`^[ \\t]*(?:env|arg)[ \\t]+([A-Za-z0-9_.-]+)[ \\t]+(?:"([^"]*)"|'([^']*)'|(${BARE}))(?=\\s|$)`, "gi")
	},
	{
		dockerfileEnvOnly: true,
		pattern: new RegExp(`(?<=[ \\t])([A-Za-z0-9_.-]+)[ \\t]*=[ \\t]*(?:"([^"]*)"|'([^']*)'|(${BARE}))(?=\\s|$)`, "gi")
	}
];
const DOCKERFILE_ENV_LINE = /^[ \t]*(?:env|arg)[ \t]+/i;
const URL_CREDENTIALS = {
	shape: "credentials in a URL",
	pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:([^\s@/]+)@/gi
};
function isLiteral(value) {
	return value !== "" && !/^\$\{?\w+\}?$/.test(value) && !/^\$\{\w+(?::?-|(?:#|##|%|%%)[^}]*)\}$/.test(value) && !/^%\{env:\w+\}%$/.test(value) && !/^\{\{.*\}\}$/.test(value) && !/^[A-Z_][A-Z0-9_]*$/.test(value) && !/^<[^<>]*>$/.test(value) && !/^(?:null|true|false|none|nil|~)$/i.test(value);
}
function capturedValue(captures) {
	return captures.find((capture) => typeof capture === "string") ?? "";
}
function matchesKnownShape(text) {
	return SHAPES.some(({ pattern }) => text.search(pattern) >= 0);
}
function findSecretShapes(text) {
	const findings = [];
	for (const [index, line] of text.split(/\r?\n/).entries()) {
		const shapes = new Set();
		for (const { shape, pattern } of SHAPES) if (line.search(pattern) >= 0) shapes.add(shape);
		for (const match of line.matchAll(URL_CREDENTIALS.pattern)) if (isLiteral(capturedValue(match.slice(1)))) shapes.add(URL_CREDENTIALS.shape);
		const isDockerEnv = DOCKERFILE_ENV_LINE.test(line);
		for (const { pattern, dockerfileEnvOnly, passwordOnly } of ASSIGNMENT_PATTERNS) {
			if (dockerfileEnvOnly && !isDockerEnv) continue;
			for (const match of line.matchAll(pattern)) {
				const kind = assignmentCredentialKind(match[1] ?? "");
				if (kind === void 0 || passwordOnly && kind !== "password") continue;
				const value = capturedValue(match.slice(2));
				if (isLiteral(value) && !matchesKnownShape(value)) shapes.add(kind === "password" ? PASSWORD_SHAPE : CREDENTIAL_SHAPE);
			}
		}
		for (const shape of shapes) findings.push({
			shape,
			line: index + 1
		});
	}
	return findings;
}
const MASK$1 = "<secret>";
function maskSecretShapes(text) {
	return text.split("\n").map((line) => {
		let masked = line;
		for (const { pattern } of SHAPES) masked = masked.replace(pattern, MASK$1);
		masked = masked.replace(URL_CREDENTIALS.pattern, (match, ...rest) => {
			const value = capturedValue(rest.slice(0, -2));
			if (!isLiteral(value)) return match;
			const at = match.lastIndexOf(value);
			return match.slice(0, at) + MASK$1 + match.slice(at + value.length);
		});
		const isDockerEnv = DOCKERFILE_ENV_LINE.test(masked);
		for (const { pattern, dockerfileEnvOnly, passwordOnly, valueInLookahead } of ASSIGNMENT_PATTERNS) {
			if (dockerfileEnvOnly && !isDockerEnv) continue;
			if (valueInLookahead) {
				const spans = [];
				for (const match of masked.matchAll(pattern)) {
					const kind = assignmentCredentialKind(match[1] ?? "");
					if (kind === void 0 || passwordOnly && kind !== "password") continue;
					const value = capturedValue(match.slice(2));
					if (!isLiteral(value)) continue;
					const after = (match.index ?? 0) + match[0].length;
					const sep = /^[ \t]*,[ \t]*["']/.exec(masked.slice(after));
					if (sep === null) continue;
					const start = after + sep[0].length;
					spans.push([start, start + value.length]);
				}
				for (const [start, end] of spans.reverse()) masked = masked.slice(0, start) + MASK$1 + masked.slice(end);
				continue;
			}
			masked = masked.replace(pattern, (match, ...rest) => {
				const kind = assignmentCredentialKind(typeof rest[0] === "string" ? rest[0] : "");
				if (kind === void 0 || passwordOnly && kind !== "password") return match;
				const value = capturedValue(rest.slice(1, -2));
				if (!isLiteral(value)) return match;
				const at = match.lastIndexOf(value);
				return match.slice(0, at) + MASK$1 + match.slice(at + value.length);
			});
		}
		return masked;
	}).join("\n");
}
// src/redact.ts
const MASK = "<secret>";
const WITHHELD = "<line withheld: it looked like it held a secret>";
const SECRET_NAME = /pass|token|secret|gslt|key|credential/i;
const MIN_SECRET_LENGTH = 6;
function knownSecrets(token, env) {
	const values = [token];
	for (const [name, value] of Object.entries(env)) if (value && SECRET_NAME.test(name)) values.push(value);
	return [...new Set(values.filter((v) => v.length >= MIN_SECRET_LENGTH))].sort((a, b) => b.length - a.length);
}
function redactor(secrets) {
	return (line) => {
		let masked = maskSecretShapes(line);
		for (const secret of secrets) masked = masked.split(secret).join(MASK);
		return findSecretShapes(masked).length > 0 ? WITHHELD : masked;
	};
}
// src/main.ts
const orNull = async (work) => {
	try {
		return await work();
	} catch {
		return null;
	}
};
const log = (message) => process.stderr.write(`opscrew-game-agent: ${message}\n`);
function createDeps(udpFamily) {
	return {
		now: () => Date.now(),
		bootAt: async () => bootTimeFrom(await orNull(() => readFile("/proc/stat", "utf8")) ?? ""),
		fetch: (url, init) => fetch(url, {
			...init,
			signal: AbortSignal.timeout(1e4)
		}),
		sleep: (ms) => setTimeout(ms),
		after: (ms) => setTimeout(ms),
		log,
		udp: () => {
			const socket = createSocket(udpFamily);
			const errors = [];
			socket.on("error", () => {
				for (const listener of errors) listener();
			});
			return {
				connect: (port, host) => new Promise((resolve, reject) => {
					socket.once("error", reject);
					socket.connect(port, host, () => {
						socket.off("error", reject);
						resolve();
					});
				}),
				send: (message) => socket.send(message),
				onMessage: (listener) => socket.on("message", (message) => listener(message)),
				onError: (listener) => errors.push(listener),
				close: () => {
					try {
						socket.close();
					} catch {}
				}
			};
		},
		tcp: () => {
			const socket = new Socket();
			const closes = [];
			socket.on("error", () => {});
			socket.on("close", () => {
				for (const listener of closes) listener();
			});
			return {
				connect: (port, host) => new Promise((resolve, reject) => {
					socket.once("error", reject);
					socket.connect(port, host, () => {
						socket.off("error", reject);
						resolve();
					});
				}),
				write: (data) => {
					socket.write(data);
				},
				onData: (listener) => socket.on("data", (chunk) => listener(chunk)),
				onClose: (listener) => closes.push(listener),
				close: () => {
					socket.destroy();
				}
			};
		},
		fs: {
			list: (dir) => orNull(() => readdir(dir)),
			...process.platform === "linux" ? { openDir: async (dir) => {
				const flags = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
				const handle = await orNull(() => open(dir, flags));
				if (!handle) return null;
				const fdPath = `/proc/self/fd/${handle.fd}`;
				return {
					resolvedPath: () => orNull(() => readlink(fdPath)),
					list: () => orNull(() => readdir(fdPath)),
					close: () => handle.close()
				};
			} } : {},
			realpath: (path) => orNull(() => realpath(path)),
			lstat: async (path) => {
				const info = await orNull(() => lstat(path, { bigint: true }));
				if (!info) return null;
				return {
					isSymbolicLink: info.isSymbolicLink(),
					isDirectory: info.isDirectory(),
					isFile: info.isFile(),
					dev: String(info.dev),
					ino: String(info.ino)
				};
			},
			open: async (path) => {
				const noFollow = constants.O_NOFOLLOW;
				let pre = null;
				if (noFollow === void 0) {
					pre = await orNull(() => lstat(path, { bigint: true }));
					if (!pre || pre.isSymbolicLink()) return null;
				}
				const file = await orNull(() => open(path, constants.O_RDONLY | (noFollow ?? 0) | (constants.O_NONBLOCK ?? 0)));
				if (!file) return null;
				if (pre) {
					const opened = await orNull(() => file.stat({ bigint: true }));
					if (!opened || opened.dev !== pre.dev || opened.ino !== pre.ino) {
						await file.close().catch(() => {});
						return null;
					}
				}
				return {
					stat: async () => {
						const info = await file.stat({ bigint: true });
						return {
							size: Number(info.size),
							isFile: info.isFile(),
							mtimeMs: Number(info.mtimeMs),
							dev: String(info.dev),
							ino: String(info.ino)
						};
					},
					...process.platform === "linux" ? { resolvedPath: () => orNull(() => readlink(`/proc/self/fd/${file.fd}`)) } : {},
					read: async (position, length) => {
						const buffer = new Uint8Array(length);
						const { bytesRead } = await file.read(buffer, 0, length, position);
						return buffer.subarray(0, bytesRead);
					},
					close: () => file.close()
				};
			}
		}
	};
}
try {
	const config = configFrom(process.env);
	const agent = createAgent(config, createDeps(config.queryHost === "::1" ? "udp6" : "udp4"), redactor(knownSecrets(config.token, process.env)));
	const stop = new AbortController();
	process.once("SIGTERM", () => stop.abort());
	process.once("SIGINT", () => stop.abort());
	await agent.run(stop.signal);
} catch (error) {
	log(error instanceof Error ? error.message : "it stopped on an unexpected error.");
	process.exitCode = 1;
}
export {};
