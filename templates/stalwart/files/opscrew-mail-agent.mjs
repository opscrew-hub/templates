#!/usr/bin/env node
/**
 * OpsCrew's mail agent for MailSrv, built into this one file with Rolldown; don't edit it by hand.
 * It reads a Stalwart mail server's health, queue length and TLS certificate expiry, and, once the
 * member connects them, its last 24 hours' traffic and account count from the Prometheus exporter
 * and, with a read-only API key, its DKIM public keys and deferred queue (each recipient cut to its
 * domain), and posts them to MailSrv on the OpsCrew dashboard with the project's agent token. It
 * only reads, and only calls out.
 *
 * Run it with Node.js 22.18 or later: `node opscrew-mail-agent.mjs`. Its settings come from the
 * environment: OPSCREW_MAILSRV_URL, OPSCREW_MAIL_AGENT_TOKEN, OPSCREW_MAIL_SERVER_ID and
 * OPSCREW_MAIL_HOSTNAME (or STALWART_HOSTNAME); optionally OPSCREW_MAIL_STALWART_URL,
 * OPSCREW_MAIL_DATA_DIR, OPSCREW_MAIL_CERT_FILE, OPSCREW_MAIL_TLS_HOST, OPSCREW_MAIL_TLS_PORT,
 * OPSCREW_MAIL_METRICS_USER, OPSCREW_MAIL_METRICS_PASS and OPSCREW_MAIL_STALWART_KEY.
 */
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { connect } from "node:tls";
import { domainToASCII } from "node:url";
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
const MAX_API_BYTES = 262144;
const JMAP_USING = ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"];
const METRIC_LINE = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{[^}]*\})?\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|NaN|[+-]?Inf)(?:\s|$)/;
function parseStalwartScrape(metricsText) {
	let queueLength;
	let accounts = null;
	let figuresValid = true;
	const counters = {
		delivered: 0,
		bounced: 0,
		all: 0
	};
	const count = (value) => Number.isFinite(value) && value >= 0 && value <= MAX_QUEUE_LENGTH ? Math.round(value) : null;
	for (const rawLine of metricsText.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const match = METRIC_LINE.exec(line);
		if (!match?.[1] || match[2] === void 0) continue;
		const name = match[1];
		const value = Number(match[2]);
		if (name === "stalwart_queue_messages") {
			if (queueLength === void 0) queueLength = count(value);
		} else if (name === "stalwart_users") {
			accounts = count(value);
			if (accounts === null) figuresValid = false;
		} else if (name.endsWith("_total")) {
			if (!Number.isFinite(value) || value < 0) {
				figuresValid = false;
				continue;
			}
			counters.all += value;
			if (name === "stalwart_delivery_delivered_total") counters.delivered = value;
			if (name === "stalwart_delivery_dsn_perm_fail_total") counters.bounced = value;
		}
	}
	return {
		queueLength: queueLength ?? null,
		metrics: figuresValid && accounts !== null ? {
			accounts,
			counters
		} : null
	};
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
async function readMetricsText(config, deps) {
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
		return await readBoundedText(res.body, MAX_METRICS_BYTES);
	} catch {
		return null;
	}
}
async function callStalwartApi(config, deps, methodCalls, maxBytes = MAX_API_BYTES) {
	if (!config.stalwartKey || !deps.localPost) return null;
	try {
		const res = await deps.localPost(`${config.stalwartUrl}/jmap/`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${config.stalwartKey}`,
				"content-type": "application/json"
			},
			body: JSON.stringify({
				using: JMAP_USING,
				methodCalls
			}),
			redirect: "error"
		});
		if (res.status !== 200) {
			await res.body?.cancel().catch(() => {});
			return {
				status: res.status,
				methodResponses: null
			};
		}
		const text = await readBoundedText(res.body, maxBytes);
		if (text === null) return {
			status: res.status,
			methodResponses: null
		};
		const parsed = JSON.parse(text);
		return {
			status: res.status,
			methodResponses: Array.isArray(parsed?.methodResponses) ? parsed.methodResponses : null
		};
	} catch {
		return null;
	}
}
const refused = (answer) => answer !== null && (answer.status === 401 || answer.status === 403);
function responseOf(responses, callId) {
	for (const entry of responses) if (Array.isArray(entry) && entry.length === 3 && typeof entry[0] === "string" && entry[2] === callId && typeof entry[1] === "object" && entry[1] !== null) return {
		name: entry[0],
		args: entry[1]
	};
	return null;
}
async function checkStalwartKey(config, deps) {
	const answer = await callStalwartApi(config, deps, [[
		"x:Account/get",
		{
			ids: null,
			properties: ["id"]
		},
		"guard"
	]]);
	if (refused(answer)) return "rejected";
	const response = answer?.methodResponses ? responseOf(answer.methodResponses, "guard") : null;
	if (!response) return "unknown";
	if (response.name === "x:Account/get") return "too-wide";
	if (response.name === "error" && response.args.type === "forbidden") return "narrow";
	return "unknown";
}
const SELECTOR = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const DOMAIN_ID = /^[A-Za-z0-9_-]{1,64}$/;
const STAGE_ORDER = [
	"active",
	"pending",
	"retiring",
	"retired"
];
function publicFields(item) {
	if (typeof item !== "object" || item === null) return null;
	const { selector, publicKey, stage, domainId } = item;
	if (typeof selector !== "string" || selector.length > 63 || !SELECTOR.test(selector)) return null;
	if (typeof publicKey !== "string" || publicKey.length > 4096 || !BASE64.test(publicKey)) return null;
	if (typeof stage !== "string" || !STAGE_ORDER.includes(stage)) return null;
	if (typeof domainId !== "string" || !DOMAIN_ID.test(domainId)) return null;
	return {
		selector,
		publicKey,
		stage,
		domainId
	};
}
async function readStalwartDkim(config, deps) {
	const answer = await callStalwartApi(config, deps, [[
		"x:DkimSignature/query",
		{},
		"q"
	], [
		"x:DkimSignature/get",
		{
			"#ids": {
				resultOf: "q",
				name: "x:DkimSignature/query",
				path: "/ids"
			},
			properties: [
				"selector",
				"publicKey",
				"stage",
				"domainId"
			]
		},
		"g"
	]]);
	if (refused(answer)) return "rejected";
	const response = answer?.methodResponses ? responseOf(answer.methodResponses, "g") : null;
	if (response?.name !== "x:DkimSignature/get" || !Array.isArray(response.args.list)) return null;
	const keys = [];
	for (const item of response.args.list) {
		const key = publicFields(item);
		if (key) keys.push(key);
	}
	return keys.sort((a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage) || a.selector.localeCompare(b.selector)).slice(0, 8);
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
	const [up, metricsText, certExpiresAt] = await Promise.all([
		readStalwartHealth(config, deps).catch(() => false),
		readMetricsText(config, deps).catch(() => null),
		readStalwartCertExpiry(config, deps).catch(() => null)
	]);
	const scrape = metricsText === null ? null : parseStalwartScrape(metricsText);
	return {
		up,
		queueLength: scrape?.queueLength ?? null,
		certExpiresAt,
		metrics: scrape?.metrics ?? null
	};
}
const MAX_QUEUE_AGE_SECONDS = 3456e4;
const MAX_QUEUE_API_BYTES = 1048576;
const QUEUE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const TOKEN = /<?[^\s<>]+>?/g;
const ADDRESS_MARK = /@|%40/i;
const ERROR_TYPES = {
	dnsError: "DNS error",
	unexpectedResponse: "Unexpected response",
	connectionError: "Connection error",
	tlsError: "TLS error",
	daneError: "DANE error",
	mtaStsError: "MTA-STS error",
	rateLimited: "Rate limited",
	concurrencyLimited: "Too many connections at once",
	io: "Input/output error",
	encryptionError: "Encryption error"
};
const text = (value) => typeof value === "string" ? value : "";
function localPartPattern(localParts) {
	const unique = [...new Set(localParts.filter(Boolean).map((part) => part.toLowerCase()))];
	if (unique.length === 0) return null;
	const alternatives = unique.sort((a, b) => b.length - a.length).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	return new RegExp(`(?<![\\w.%+-])(?:${alternatives.join("|")})(?![\\w+-])`, "gi");
}
function scrubReason(reason, localParts) {
	let out = reason.replace(/[\p{Cc}\p{Cs}]+/gu, " ").replace(TOKEN, (token) => ADDRESS_MARK.test(token) ? "<address>" : token);
	if (localParts) out = out.replace(localParts, "<local part>");
	return out.replace(/\s+/g, " ").trim();
}
function capReason(reason) {
	return reason.slice(0, 300).replace(/\p{Cs}$/u, "").trim() || "No reason given";
}
function domainOf(address) {
	const at = address.lastIndexOf("@");
	if (at < 0) return null;
	const domain = domainToASCII(address.slice(at + 1).toLowerCase());
	return domain && domain.length <= 253 && HOSTNAME.test(domain) ? domain : null;
}
function entryOf(queueId, age, address, recipient, localParts) {
	if (typeof recipient !== "object" || recipient === null) return null;
	const status = recipient.status;
	if (typeof status !== "object" || status === null) return null;
	const fields = status;
	if (fields["@type"] !== "TemporaryFailure") return null;
	const domain = domainOf(address);
	if (!domain) return null;
	const code = fields.responseCode;
	const reason = text(fields.responseMessage) || [ERROR_TYPES[text(fields.errorType)], text(fields.errorMessage)].filter(Boolean).join(": ");
	return {
		queueId,
		domain,
		age,
		code: typeof code === "number" && Number.isInteger(code) && code >= 200 && code <= 599 ? code : null,
		reason: capReason(scrubReason(reason, localParts))
	};
}
async function readStalwartQueue(config, deps, now) {
	const answer = await callStalwartApi(config, deps, [[
		"x:QueuedMessage/query",
		{ limit: 200 },
		"qq"
	], [
		"x:QueuedMessage/get",
		{
			"#ids": {
				resultOf: "qq",
				name: "x:QueuedMessage/query",
				path: "/ids"
			},
			properties: ["createdAt", "recipients"]
		},
		"qg"
	]], MAX_QUEUE_API_BYTES);
	if (refused(answer)) return "rejected";
	const response = answer?.methodResponses ? responseOf(answer.methodResponses, "qg") : null;
	if (response?.name !== "x:QueuedMessage/get" || !Array.isArray(response.args.list)) return null;
	const entries = [];
	for (const item of response.args.list) {
		if (typeof item !== "object" || item === null) continue;
		const { id, createdAt, recipients } = item;
		if (typeof id !== "string" || !QUEUE_ID.test(id)) continue;
		const created = typeof createdAt === "string" ? Date.parse(createdAt) : NaN;
		if (!Number.isFinite(created)) continue;
		if (typeof recipients !== "object" || recipients === null || Array.isArray(recipients)) continue;
		const age = Math.min(Math.max(Math.round((now - created) / 1e3), 0), MAX_QUEUE_AGE_SECONDS);
		const localParts = localPartPattern(Object.keys(recipients).filter((address) => address.includes("@")).map((address) => address.slice(0, address.lastIndexOf("@"))));
		for (const [address, recipient] of Object.entries(recipients)) {
			const entry = entryOf(id, age, address, recipient, localParts);
			if (entry) entries.push(entry);
		}
	}
	return entries.sort((a, b) => b.age - a.age).slice(0, 50);
}
const MAX_TRAFFIC_FIGURE = 1e8;
const MAX_SAMPLES = 2e3;
var TrafficWindow = class {
	samples = [];
	add(at, counters) {
		const last = this.samples.at(-1);
		if (!last || at <= last.at || at - last.at > 3e5) {
			this.samples = [{
				at,
				...counters,
				sentStep: 0,
				bouncedStep: 0
			}];
			return;
		}
		const restarted = counters.all < last.all || counters.delivered < last.delivered || counters.bounced < last.bounced;
		this.samples.push({
			at,
			...counters,
			sentStep: restarted ? counters.delivered : counters.delivered - last.delivered,
			bouncedStep: restarted ? counters.bounced : counters.bounced - last.bounced
		});
		while (this.samples.length > MAX_SAMPLES || this.samples[0] !== void 0 && this.samples[0].at < at - 864e5) this.samples.shift();
	}
	figures() {
		const [first, ...rest] = this.samples;
		if (!first || rest.length === 0) return null;
		let sent = 0;
		let bounced = 0;
		for (const sample of rest) {
			sent += sample.sentStep;
			bounced += sample.bouncedStep;
		}
		return {
			since: first.at,
			sent: Math.min(sent, MAX_TRAFFIC_FIGURE),
			bounced: Math.min(bounced, MAX_TRAFFIC_FIGURE)
		};
	}
};
const HEARTBEAT_MS = 6e4;
const TOO_WIDE = "The key in OPSCREW_MAIL_STALWART_KEY holds more than read access, so the agent doesn't use it. Create an API key in Stalwart with only the read permissions MailSrv's tab lists, and replace it.";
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
	const stalwartKey = env[`${ENV_PREFIX}_STALWART_KEY`]?.trim() || null;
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
		metricsPassword,
		stalwartKey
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
	const probeDeps = {
		localGet: deps.localGet,
		localPost: deps.localPost,
		tlsProbe: deps.tlsProbe,
		files,
		retryDelay: () => deps.sleep(250)
	};
	const traffic = new TrafficWindow();
	let keyState = config.stalwartKey ? "unchecked" : null;
	let dkim = null;
	let deferred = null;
	let keyCheckedAt = Number.NEGATIVE_INFINITY;
	let dkimReadAt = Number.NEGATIVE_INFINITY;
	const refreshKey = async (now) => {
		if (!config.stalwartKey) return;
		if ((keyState === "too-wide" || keyState === "rejected") && now - keyCheckedAt < 9e5) return;
		deferred = null;
		const guard = await checkStalwartKey(config, probeDeps);
		if (guard !== "narrow") {
			dkim = null;
			if (guard === "unknown") {
				keyState = "unchecked";
				return;
			}
			keyCheckedAt = now;
			if (guard === "too-wide" && keyState !== "too-wide") safeLog(TOO_WIDE);
			keyState = guard;
			return;
		}
		if (keyState !== "connected" || now - dkimReadAt >= 9e5) {
			const keys = await readStalwartDkim(config, probeDeps);
			if (keys === "rejected" || keys === null) {
				dkim = null;
				keyState = keys === "rejected" ? "rejected" : "unchecked";
				if (keys === "rejected") keyCheckedAt = now;
				return;
			}
			dkim = keys;
			dkimReadAt = now;
		}
		keyState = "connected";
		const entries = await readStalwartQueue(config, probeDeps, now);
		if (entries === "rejected") {
			dkim = null;
			keyState = "rejected";
			keyCheckedAt = now;
			return;
		}
		deferred = entries;
	};
	const heartbeat = async () => {
		const [reading] = await Promise.all([readStalwartStatus(config, probeDeps), refreshKey(deps.now()).catch(() => {
			keyState = "unchecked";
			dkim = null;
			deferred = null;
		})]);
		const body = {
			v: 1,
			type: "heartbeat",
			up: reading.up,
			queueLength: reading.queueLength,
			certExpiresAt: reading.certExpiresAt
		};
		if (reading.metrics) {
			traffic.add(deps.now(), reading.metrics.counters);
			const figures = traffic.figures();
			if (figures) body.traffic = {
				since: new Date(figures.since).toISOString(),
				sent: figures.sent,
				bounced: figures.bounced
			};
			body.accounts = reading.metrics.accounts;
		}
		if (keyState !== null) {
			if (keyState === "connected" && dkim) body.dkim = dkim;
			body.stalwartKey = keyState;
			if (keyState === "connected" && deferred) body.deferred = deferred;
		}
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
			await deps.sleep(HEARTBEAT_MS, signal);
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
	localPost: (url, init) => fetch(url, {
		...init,
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	}),
	tlsProbe: probeLocalTlsCert,
	sleep: async (ms, signal) => {
		await orNull(() => setTimeout(ms, void 0, { signal }));
	},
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
