#!/usr/bin/env node
/**
 * OpsCrew's game agent for GameSrv, built into this one file with Rolldown; don't edit it by hand.
 * It reads a game server's state, build, player count, mod install records and console and posts
 * them to GameSrv on the OpsCrew dashboard with the project's game agent token. It only reads, and
 * only calls out.
 *
 * Run it with Node.js 22.18 or later: `node opscrew-game-agent.mjs`. Its settings come from the
 * environment: GAMESRV_URL, GAMESRV_AGENT_TOKEN, GAMESRV_SERVER_ID, GAMESRV_DATA_DIR,
 * GAMESRV_INSTANCE, GAMESRV_QUERY_PORT and GAMESRV_QUERY_HOST.
 */
import { createSocket } from "node:dgram";
import { constants } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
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
	async openConfined(path) {
		const [root, real] = await Promise.all([this.fs.realpath(this.dataDir), this.fs.realpath(path)]);
		if (!root || !real) return null;
		const inside = real.startsWith(root.endsWith("/") ? root : `${root}/`);
		let handle = null;
		try {
			handle = inside ? await this.fs.open(path) : null;
			if (handle && (await handle.stat()).isFile) return handle;
		} catch {}
		await handle?.close();
		this.once(path, `Skipped ${path}: it isn't a regular file inside ${this.dataDir}.`);
		return null;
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
// src/status.ts
const CONTROL_DIR = "/opscrew-control";
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CRASH_AFTER_MS = 9e4;
async function readState(files, control, source, now) {
	if (!source.instance) return "unknown";
	if (await updatePending(files, control, source.dataDir)) return "updating";
	const lockDir = `${source.dataDir}/lgsm/lock`;
	const locks = await files.fs.list(lockDir);
	if (!locks) return "unknown";
	if (locks.includes(`${source.instance}-starting.lock`)) return "starting";
	const startedAt = await files.modifiedAt(`${lockDir}/${source.instance}-started.lock`);
	if (startedAt === null) return "stopped";
	const aliveAt = await files.modifiedAt(`${source.dataDir}/.opscrew-alive`) ?? -1e400;
	const quiet = (at) => now - at > CRASH_AFTER_MS;
	return quiet(startedAt) && quiet(aliveAt) ? "crashed" : "running";
}
async function updatePending(files, control, dataDir) {
	const idIn = async (from, path) => (await from.readConfined(path, 1024))?.replace(/\n+$/, "") ?? null;
	const requested = await idIn(control, `${CONTROL_DIR}/update-request`);
	if (requested === null || !REQUEST_ID.test(requested)) return false;
	return requested !== await idIn(files, `${dataDir}/.opscrew-update-applied`);
}
async function readBuild(files, dataDir) {
	const dir = `${dataDir}/serverfiles/steamapps`;
	const manifest = (await files.fs.list(dir) ?? []).find((name) => /^appmanifest_\d+\.acf$/.test(name));
	if (!manifest) return null;
	const text = await files.readConfined(`${dir}/${manifest}`, 65536) ?? "";
	return /"buildid"\s+"(\d{1,20})"/.exec(text)?.[1] ?? null;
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
			const identity = await this.files.fs.identity(this.path);
			if (identity === null) return lines;
			this.handle = await this.files.openConfined(this.path);
			if (!this.handle) return lines;
			this.identity = identity;
			this.offset = first ? (await this.handle.stat()).size : 0;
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
		if (this.offset >= size && await this.files.fs.identity(this.path) !== this.identity) {
			if (this.partial) lines.push(cleanLine(this.partial));
			await this.close();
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
	const port = env[`${ENV_PREFIX}_QUERY_PORT`]?.trim();
	const queryPort = port ? Number(port) : null;
	if (queryPort !== null && !(Number.isInteger(queryPort) && queryPort > 0 && queryPort < 65536)) throw new Error(`${ENV_PREFIX}_QUERY_PORT must be a port number between 1 and 65535.`);
	const instance = env[`${ENV_PREFIX}_INSTANCE`]?.trim() || env.GAMESERVER?.trim() || null;
	if (instance && !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(instance)) throw new Error(`${ENV_PREFIX}_INSTANCE must be LinuxGSM's instance name, such as vhserver.`);
	const queryHost = env[`${ENV_PREFIX}_QUERY_HOST`]?.trim() || "app";
	if (queryHost !== "app" && queryHost !== "127.0.0.1" && queryHost !== "::1") throw new Error(`${ENV_PREFIX}_QUERY_HOST must be app, 127.0.0.1, or ::1.`);
	return {
		url,
		token: need(`${ENV_PREFIX}_AGENT_TOKEN`),
		serverId,
		dataDir: env[`${ENV_PREFIX}_DATA_DIR`]?.trim() || "/data",
		instance,
		queryHost,
		queryPort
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
			status: await readState(files, control, config, deps.now())
		};
		const build = await readBuild(files, config.dataDir);
		if (build) body.gameVersion = build;
		const mods = await readMods(files, config.dataDir, redact);
		if (mods) body.mods = mods;
		if (config.queryPort) {
			const info = await queryInfo(deps, config.queryHost, config.queryPort);
			if (info) {
				body.playersOnline = info.players;
				body.playersMax = info.maxPlayers;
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
const KEY = "[A-Za-z0-9_.-]*(?:password|passwd)";
const BARE = `[^\\s"'#;,|>]+`;
const VALUE_SHAPES = [
	{
		shape: PASSWORD_SHAPE,
		pattern: new RegExp(`(?<![A-Za-z0-9_])${KEY}["']?[ \\t]*(?:=>|:=|=|:|,)[ \\t]*(?:"([^"]*)"|'([^']*)')`, "gi")
	},
	{
		shape: PASSWORD_SHAPE,
		pattern: new RegExp(`(?:^[ \\t]*(?:(?:export|env|arg)[ \\t]+|-[ \\t]+)?|--)${KEY}[ \\t]*[:=][ \\t]*(${BARE})(?=\\s|$)`, "gi")
	},
	{
		shape: PASSWORD_SHAPE,
		pattern: new RegExp(`^[ \\t]*(?:env|arg)[ \\t]+(?:.*?[ \\t])?${KEY}(?:[ \\t]*=[ \\t]*|[ \\t]+)(?:"([^"]*)"|'([^']*)'|(${BARE}))(?=\\s|$)`, "gi")
	},
	{
		shape: "credentials in a URL",
		pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:([^\s@/]+)@/gi
	}
];
function isLiteral(value) {
	return value !== "" && !/^\$\{?\w+\}?$/.test(value) && !/^%\{env:\w+\}%$/.test(value) && !/^\{\{.*\}\}$/.test(value) && !/^[A-Z_][A-Z0-9_]*$/.test(value) && !/^<[^<>]*>$/.test(value) && !/^(?:null|true|false|none|nil|~)$/i.test(value);
}
function capturedValue(captures) {
	return captures.find((capture) => typeof capture === "string") ?? "";
}
function findSecretShapes(text) {
	const findings = [];
	for (const [index, line] of text.split(/\r?\n/).entries()) {
		const shapes = new Set();
		for (const { shape, pattern } of SHAPES) if (line.search(pattern) >= 0) shapes.add(shape);
		for (const { shape, pattern } of VALUE_SHAPES) for (const match of line.matchAll(pattern)) if (isLiteral(capturedValue(match.slice(1)))) shapes.add(shape);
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
		for (const { pattern } of VALUE_SHAPES) masked = masked.replace(pattern, (match, ...rest) => {
			const value = capturedValue(rest.slice(0, -2));
			if (!isLiteral(value)) return match;
			const at = match.lastIndexOf(value);
			return match.slice(0, at) + MASK$1 + match.slice(at + value.length);
		});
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
		fs: {
			list: (dir) => orNull(() => readdir(dir)),
			realpath: (path) => orNull(() => realpath(path)),
			identity: async (path) => (await orNull(() => stat(path)))?.ino ?? null,
			open: async (path) => {
				const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
				return {
					stat: async () => {
						const info = await file.stat();
						return {
							size: info.size,
							isFile: info.isFile(),
							mtimeMs: info.mtimeMs
						};
					},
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
