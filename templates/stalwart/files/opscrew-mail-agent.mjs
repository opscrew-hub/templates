#!/usr/bin/env node
/**
 * OpsCrew's mail agent for MailSrv, built into this one file with Rolldown; don't edit it by hand.
 * It reads a Stalwart mail server's health, queue length and TLS certificate expiry and posts them
 * to MailSrv on the OpsCrew dashboard with the project's agent token. It only reads, and only
 * calls out.
 *
 * Run it with Node.js 22.18 or later: `node opscrew-mail-agent.mjs`. Its settings come from the
 * environment: OPSCREW_MAILSRV_URL, OPSCREW_MAIL_AGENT_TOKEN, OPSCREW_MAIL_SERVER_ID and
 * OPSCREW_MAIL_HOSTNAME (or STALWART_HOSTNAME); optionally OPSCREW_MAIL_STALWART_URL,
 * OPSCREW_MAIL_DATA_DIR, OPSCREW_MAIL_CERT_FILE, OPSCREW_MAIL_TLS_HOST, OPSCREW_MAIL_TLS_PORT,
 * OPSCREW_MAIL_METRICS_USER and OPSCREW_MAIL_METRICS_PASS.
 */
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { connect } from "node:tls";
import { X509Certificate } from "node:crypto";
// src/files.ts
const MAX_CERT_BYTES = 65536;
function normalizeSlashes(p) {
	return p.replace(/\\/g, "/").replace(/\/+$/, "");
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
		const [rootRaw, realRaw] = await Promise.all([this.fs.realpath(this.dataDir), this.fs.realpath(path)]);
		if (!rootRaw || !realRaw) return null;
		const root = normalizeSlashes(rootRaw);
		const real = normalizeSlashes(realRaw);
		const prefix = root === "" ? "/" : `${root}/`;
		const inside = real.startsWith(prefix);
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
		const handle = await this.openConfined(path);
		if (!handle) return null;
		try {
			const { size } = await handle.stat();
			if (size > max) {
				this.once(path, `Skipped ${path}: it is larger than ${Math.round(max / 1024)} KB.`);
				return null;
			}
			return new TextDecoder().decode(await handle.read(0, max));
		} catch {
			this.once(path, `Skipped ${path}: it could not be read.`);
			return null;
		} finally {
			await handle.close().catch(() => {});
		}
	}
	once(path, message) {
		if (this.warned.has(path)) return;
		this.warned.add(path);
		this.warn(message);
	}
};
// src/stalwart.ts
const MAX_METRICS_BYTES = 524288;
const MAX_QUEUE_LENGTH = 1e8;
function parseStalwartQueueLength(metricsText) {
	for (const rawLine of metricsText.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const match = /^stalwart_queue_messages(?:\{[^}]*\})?\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(?:\s|$)/.exec(line);
		if (!match?.[1]) continue;
		const parsed = Number(match[1]);
		if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_QUEUE_LENGTH) return null;
		return Math.round(parsed);
	}
	return null;
}
function parseCertificateExpiryForHost(pemText, hostname) {
	const match = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/.exec(pemText);
	if (!match?.[0]) return null;
	try {
		return expiryFromX509ForHost(new X509Certificate(match[0]), hostname);
	} catch {
		return null;
	}
}
function expiryFromX509ForHost(cert, hostname) {
	if (!cert.checkHost(hostname)) return null;
	const parsedMs = Date.parse(cert.validTo);
	if (!Number.isFinite(parsedMs)) return null;
	return new Date(parsedMs).toISOString();
}
async function readBoundedText(body, maxBytes) {
	if (!body) return null;
	if (!body.getReader) {
		await body.cancel().catch(() => {});
		return null;
	}
	const reader = body.getReader();
	const chunks = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			if (total + value.byteLength > maxBytes) {
				await reader.cancel().catch(() => {});
				return null;
			}
			chunks.push(value);
			total += value.byteLength;
		}
	} catch {
		await reader.cancel().catch(() => {});
		return null;
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(combined);
}
async function readStalwartHealth(config, deps) {
	const attempt = async () => {
		const res = await deps.localGet(`${config.stalwartUrl}/healthz/ready`, {
			method: "GET",
			headers: {},
			redirect: "error"
		});
		await res.body?.cancel().catch(() => {});
		return res.status === 200;
	};
	try {
		return await attempt();
	} catch {
		try {
			await deps.retryDelay?.();
			return await attempt();
		} catch {
			return false;
		}
	}
}
async function readStalwartQueueLength(config, deps) {
	const headers = { accept: "text/plain; version=0.0.4" };
	if (config.metricsUsername !== null && config.metricsPassword !== null) headers.authorization = `Basic ${Buffer.from(`${config.metricsUsername}:${config.metricsPassword}`, "utf8").toString("base64")}`;
	try {
		const res = await deps.localGet(`${config.stalwartUrl}/metrics/prometheus`, {
			method: "GET",
			headers,
			redirect: "error"
		});
		if (res.status !== 200) {
			await res.body?.cancel().catch(() => {});
			return null;
		}
		const text = await readBoundedText(res.body, MAX_METRICS_BYTES);
		return text === null ? null : parseStalwartQueueLength(text);
	} catch {
		return null;
	}
}
async function readStalwartCertExpiry(config, deps) {
	if (config.certFile) try {
		const pem = await deps.files.readConfined(config.certFile, MAX_CERT_BYTES);
		if (pem) return parseCertificateExpiryForHost(pem, config.hostname);
	} catch {}
	if (config.tlsPort !== null) try {
		const cert = await deps.tlsProbe(config.tlsHost, config.tlsPort, config.hostname);
		if (cert) return expiryFromX509ForHost(cert, config.hostname);
	} catch {
		return null;
	}
	return null;
}
async function readStalwartStatus(config, deps) {
	const [up, queueLength, certExpiresAt] = await Promise.all([
		readStalwartHealth(config, deps).catch(() => false),
		readStalwartQueueLength(config, deps).catch(() => null),
		readStalwartCertExpiry(config, deps).catch(() => null)
	]);
	return {
		up,
		queueLength,
		certExpiresAt
	};
}
const HEARTBEAT_MS = 6e4;
const ENV_PREFIX = "OPSCREW_MAIL";
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
function isLiteralLoopback(host) {
	const normalized = host.toLowerCase().replace(/^\[|\]$/g, "");
	return normalized === "127.0.0.1" || normalized === "::1";
}
function isAllowedStalwartHost(host) {
	const normalized = host.toLowerCase().replace(/^\[|\]$/g, "");
	return normalized === "app" || isLiteralLoopback(normalized);
}
function configFrom(env) {
	const need = (name) => {
		const value = env[name]?.trim();
		if (!value) throw new Error(`${name} is not set. Set it in the mail worker's settings and restart it.`);
		return value;
	};
	const url = need("OPSCREW_MAILSRV_URL").replace(/\/+$/, "");
	const parsedUrl = URL.canParse(url) ? new URL(url) : null;
	const localDashboard = parsedUrl ? isLiteralLoopback(parsedUrl.hostname) : false;
	if (!parsedUrl || !(parsedUrl.protocol === "https:" || localDashboard && parsedUrl.protocol === "http:")) throw new Error("OPSCREW_MAILSRV_URL must be an https:// address of MailSrv's agent routes.");
	const serverId = need(`${ENV_PREFIX}_SERVER_ID`);
	if (!/^[0-9a-f-]{36}$/i.test(serverId)) throw new Error(`${ENV_PREFIX}_SERVER_ID must be the mail server's id from MailSrv.`);
	const hostname = (env[`${ENV_PREFIX}_HOSTNAME`]?.trim() || env.STALWART_HOSTNAME?.trim() || "").replace(/\.+$/, "").toLowerCase();
	if (!hostname || hostname.length > 253 || !HOSTNAME_RE.test(hostname)) throw new Error(`${ENV_PREFIX}_HOSTNAME (or STALWART_HOSTNAME) must be set to the mail server's hostname, such as mail.example.com.`);
	const stalwartUrl = (env[`${ENV_PREFIX}_STALWART_URL`]?.trim() || "http://app:8080").replace(/\/+$/, "");
	const parsedStalwart = URL.canParse(stalwartUrl) ? new URL(stalwartUrl) : null;
	if (!parsedStalwart || parsedStalwart.protocol !== "http:" && parsedStalwart.protocol !== "https:" || !isAllowedStalwartHost(parsedStalwart.hostname)) throw new Error(`${ENV_PREFIX}_STALWART_URL must point to Stalwart at app, 127.0.0.1, or ::1.`);
	const tlsHost = env[`${ENV_PREFIX}_TLS_HOST`]?.trim() || "app";
	if (!isAllowedStalwartHost(tlsHost)) throw new Error(`${ENV_PREFIX}_TLS_HOST must be app, 127.0.0.1, or ::1.`);
	const rawTlsPort = env[`${ENV_PREFIX}_TLS_PORT`]?.trim();
	let tlsPort = 993;
	if (rawTlsPort === "0" || rawTlsPort?.toLowerCase() === "none") tlsPort = null;
	else if (rawTlsPort) {
		const parsedPort = Number(rawTlsPort);
		if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) throw new Error(`${ENV_PREFIX}_TLS_PORT must be a port number between 1 and 65535, or 0.`);
		tlsPort = parsedPort;
	}
	const metricsUsername = env[`${ENV_PREFIX}_METRICS_USER`]?.trim() || null;
	const metricsPassword = env[`${ENV_PREFIX}_METRICS_PASS`]?.trim() || null;
	return {
		url,
		token: need(`${ENV_PREFIX}_AGENT_TOKEN`),
		serverId,
		hostname,
		stalwartUrl,
		dataDir: env[`${ENV_PREFIX}_DATA_DIR`]?.trim() || "/var/lib/stalwart",
		certFile: env[`${ENV_PREFIX}_CERT_FILE`]?.trim() || null,
		tlsHost,
		tlsPort,
		metricsUsername,
		metricsPassword
	};
}
function createAgent(config, deps, redact) {
	const safeLog = (message) => deps.log(redact(message));
	const files = new Files(deps.fs, config.dataDir, safeLog);
	let lastProblem = "";
	const report = (problem) => {
		if (problem && problem !== lastProblem) safeLog(problem);
		lastProblem = problem;
	};
	const heartbeat = async () => {
		const reading = await readStalwartStatus(config, {
			localGet: deps.localGet,
			tlsProbe: deps.tlsProbe,
			files,
			retryDelay: () => deps.sleep(250)
		});
		const body = {
			v: 1,
			type: "heartbeat",
			up: reading.up,
			queueLength: reading.queueLength,
			certExpiresAt: reading.certExpiresAt
		};
		try {
			const { status, body: answer } = await deps.post(`${config.url}/agent/servers/${config.serverId}/heartbeat`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${config.token}`,
					"content-type": "application/json"
				},
				body: JSON.stringify(body),
				redirect: "error"
			});
			await answer?.cancel().catch(() => {});
			if (status >= 200 && status < 300) {
				report("");
				return true;
			}
			report(status === 401 || status === 403 ? "MailSrv refused the agent's token. Give the worker a token of one of the project's agents with access to MailSrv." : `MailSrv answered ${status}; the agent keeps trying.`);
		} catch {
			report("MailSrv could not be reached; the agent keeps trying.");
		}
		return false;
	};
	const run = async (signal) => {
		while (!signal.aborted) {
			await heartbeat();
			if (signal.aborted) break;
			await deps.sleep(HEARTBEAT_MS);
		}
	};
	return {
		heartbeat,
		run
	};
}
// src/redact.ts
const MASK = "<secret>";
const WITHHELD = "<line withheld: it looked like it held a secret>";
const SECRET_ENV_NAME = /pass|token|secret|key|credential|auth/i;
const MIN_SECRET_LENGTH = 6;
const SECRET_SHAPES = [
	/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
	/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g,
	/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
	/([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^/\s@]+)(@)/gi,
	/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/g,
	/\b(password|passwd|secret|token|api[_-]?key|private[_-]?key)\s*([:=])\s*([^\s,'";]+)/gi
];
function maskShapes(text) {
	let out = text;
	out = out.replace(SECRET_SHAPES[0], MASK);
	out = out.replace(SECRET_SHAPES[1], MASK);
	out = out.replace(SECRET_SHAPES[2], `$1 ${MASK}`);
	out = out.replace(SECRET_SHAPES[3], `$1${MASK}$3`);
	out = out.replace(SECRET_SHAPES[4], MASK);
	out = out.replace(SECRET_SHAPES[5], `$1$2${MASK}`);
	return out;
}
function hasResidualSecretShape(text) {
	for (const pattern of [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/]) if (pattern.test(text)) return true;
	return false;
}
function knownSecrets(token, env) {
	const values = [token];
	for (const [name, value] of Object.entries(env)) if (value && SECRET_ENV_NAME.test(name)) values.push(value);
	return [...new Set(values.filter((v) => v.length >= MIN_SECRET_LENGTH))].sort((a, b) => b.length - a.length);
}
function redactor(secrets) {
	return (text) => {
		let masked = maskShapes(text);
		for (const secret of secrets) masked = masked.split(secret).join(MASK);
		return hasResidualSecretShape(masked) ? WITHHELD : masked;
	};
}
// src/main.ts
const REQUEST_TIMEOUT_MS = 1e4;
const TLS_PROBE_TIMEOUT_MS = 5e3;
const orNull = async (work) => {
	try {
		return await work();
	} catch {
		return null;
	}
};
function probeLocalTlsCert(host, port, servername) {
	return new Promise((resolve) => {
		let settled = false;
		const finish = (cert) => {
			if (settled) return;
			settled = true;
			socket.destroy();
			resolve(cert);
		};
		const socket = connect({
			host,
			port,
			servername,
			rejectUnauthorized: false,
			timeout: TLS_PROBE_TIMEOUT_MS
		});
		socket.once("secureConnect", () => {
			finish(socket.getPeerX509Certificate() ?? null);
		});
		socket.once("timeout", () => finish(null));
		socket.once("error", () => finish(null));
	});
}
const deps = {
	now: () => Date.now(),
	post: (url, init) => fetch(url, {
		...init,
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	}),
	localGet: (url, init) => fetch(url, {
		...init,
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	}),
	tlsProbe: probeLocalTlsCert,
	sleep: (ms) => setTimeout(ms),
	log: (message) => process.stderr.write(`opscrew-mail-agent: ${message}\n`),
	fs: {
		realpath: (path) => orNull(() => realpath(path)),
		open: async (path) => {
			const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
			return {
				stat: async () => {
					const info = await file.stat();
					return {
						size: info.size,
						isFile: info.isFile()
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
try {
	const config = configFrom(process.env);
	const agent = createAgent(config, deps, redactor(knownSecrets(config.token, process.env)));
	const stop = new AbortController();
	process.once("SIGTERM", () => stop.abort());
	process.once("SIGINT", () => stop.abort());
	await agent.run(stop.signal);
} catch (error) {
	const fallbackRedact = redactor(knownSecrets("", process.env));
	deps.log(fallbackRedact(error instanceof Error ? error.message : "stopped on an unexpected error."));
	process.exitCode = 1;
}
export {};
