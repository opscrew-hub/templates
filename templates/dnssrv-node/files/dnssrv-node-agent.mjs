/**
 * DNSSrv's node agent: it pulls the zones a DNS node serves from DNSSrv and writes them into the
 * node's own PowerDNS through its HTTP API.
 *
 * One file, Node's built-ins only, no dependencies: it is compiled as it is and shipped as one
 * starter file. Every side effect (`fetch`, the clock, timers, the environment, signals, the log)
 * comes in as a parameter; only the entry point at the end of the file reads `process`.
 *
 * It runs as `node dnssrv-node-agent.mjs` and reads its config from the environment:
 * - `DNSSRV_URL`: the OpsCrew dashboard's address, `https` only;
 * - `DNSSRV_NODE_TOKEN`: the node's token from "Your nameservers";
 * - `PDNS_AUTH_API_KEY`: the key of the node's PowerDNS HTTP API;
 * - `PDNS_AUTH_API_URL`: PowerDNS's address on the node's private network (default
 *   `http://pdns:8081`);
 * - `DNSSRV_PULL_SECONDS`: how often it pulls, 15 to 300 seconds (default 30).
 *
 * The build: from `packages/node-agent`, plain `tsc` writes `dist/dnssrv-node-agent.mjs`, which is
 * committed. `build.test.ts` holds the exact command and checks the committed file against it.
 *
 * Its rules:
 * - Every DNSSrv answer is validated by hand before it is used, with the same rules as the
 *   module's wire schemas (types, caps, canonical names, apex rules). An invalid answer is
 *   refused whole.
 * - Keep-last-good: a network error, a `5xx`, a `401` or an invalid answer changes nothing in
 *   PowerDNS, which keeps serving its last good copy.
 * - A zone is deleted only when a successful, validated list leaves it out, and a list that would
 *   delete every zone is applied only on its second pull in a row.
 * - Each zone is applied with one atomic `PATCH`: every `DELETE` before every `REPLACE`.
 * - The node token and the PowerDNS API key never appear in an error or a log line.
 * - It pulls every `DNSSRV_PULL_SECONDS`, backs off up to 5 minutes when DNSSrv's list or PowerDNS
 *   fails, reports the serials PowerDNS serves after each change and at least every 5 minutes, and
 *   stops on `SIGTERM`.
 */
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
// -----------------------------------------------------------------------------------------------
// The wire: the same limits as the module's schemas
// -----------------------------------------------------------------------------------------------
/** The RRset types a DNS node serves. */
export const NODE_RRSET_TYPES = [
    "SOA",
    "NS",
    "A",
    "AAAA",
    "CNAME",
    "ALIAS",
    "MX",
    "TXT",
    "CAA",
    "SRV",
];
export const MIN_TTL = 60;
export const MAX_TTL = 86_400;
/** The records a zone holds besides the apex `SOA` and `NS`, and the records of one RRset. */
export const MAX_RECORDS_PER_ZONE = 500;
export const MAX_SOA_SERIAL = 4_294_967_295;
export const MAX_NODE_CONTENT_LENGTH = 16_384;
/** The zones one list may name. */
export const MAX_LISTED_ZONES = 10_000;
const RRSET_TYPES = new Set(NODE_RRSET_TYPES);
const STANDARD_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** Up to 63 characters; may start with `_` (`_dmarc`, `_acme-challenge`). */
const OWNER_LABEL = /^(?:_[a-z0-9_-]{0,61}[a-z0-9]|_[a-z0-9]|[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?)$/;
const RESERVED_APEX = "opscrew.dev";
const RESERVED_SUFFIXES = [
    ".localhost",
    ".local",
    ".internal",
    ".arpa",
    ".invalid",
    ".test",
    ".example",
    ".onion",
    ".alt",
    ".opscrew.dev",
];
function isObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function hasOnlyKeys(value, keys) {
    return Object.keys(value).every((key) => keys.includes(key));
}
function isWholeNumber(value, min, max) {
    return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}
/**
 * A zone apex as it goes on the wire: lower-case ASCII labels, at least two, no trailing dot, and
 * not reserved. The server also checks the public suffix list when a zone is added; the agent
 * can't carry that list, so it refuses only a numeric top-level label (which no suffix has).
 */
export function isNodeApex(value) {
    if (typeof value !== "string" || value.length < 1 || value.length > 253)
        return false;
    const labels = value.split(".");
    if (labels.length < 2 || !labels.every((label) => STANDARD_LABEL.test(label)))
        return false;
    if (/^[0-9]+$/.test(labels[labels.length - 1] ?? ""))
        return false;
    return value !== RESERVED_APEX && !RESERVED_SUFFIXES.some((suffix) => value.endsWith(suffix));
}
/** Whether `name` is a canonical FQDN inside `apex`: the apex itself or labels under it. */
function isCanonicalOwner(name, apex) {
    const apexName = `${apex}.`;
    if (name === apexName)
        return true;
    // 254 characters with the trailing dot: the 253-character DNS limit.
    if (name.length > 254 || !name.endsWith(`.${apexName}`))
        return false;
    const labels = name.slice(0, -(apexName.length + 1)).split(".");
    return labels.every((label, index) => (index === 0 && label === "*") || OWNER_LABEL.test(label));
}
function checkRecord(value) {
    if (!isObject(value) || !hasOnlyKeys(value, ["content", "disabled"])) {
        return "a record must be { content, disabled? }";
    }
    const { content, disabled } = value;
    if (typeof content !== "string" ||
        content.length < 1 ||
        content.length > MAX_NODE_CONTENT_LENGTH) {
        return `a record's content must be 1 to ${MAX_NODE_CONTENT_LENGTH} characters`;
    }
    if (!Object.hasOwn(value, "disabled"))
        return { content };
    if (typeof disabled !== "boolean")
        return "a record's disabled flag must be true or false";
    return { content, disabled };
}
function checkRrset(value, apex) {
    if (!isObject(value) || !hasOnlyKeys(value, ["name", "type", "ttl", "records"])) {
        return "an RRset must be { name, type, ttl, records }";
    }
    const { name, type, ttl, records } = value;
    if (typeof type !== "string" || !RRSET_TYPES.has(type))
        return "its type isn't one a node serves";
    if (!isWholeNumber(ttl, MIN_TTL, MAX_TTL)) {
        return `its TTL must be a whole number from ${MIN_TTL} to ${MAX_TTL}`;
    }
    if (typeof name !== "string" || !isCanonicalOwner(name, apex)) {
        return "its name isn't a canonical name inside the zone";
    }
    if (type === "SOA" && name !== `${apex}.`)
        return "a SOA belongs only at the apex";
    if (type === "CNAME" && name === `${apex}.`)
        return "a CNAME can't sit at the apex";
    if (!Array.isArray(records) || records.length < 1 || records.length > MAX_RECORDS_PER_ZONE) {
        return `it must hold 1 to ${MAX_RECORDS_PER_ZONE} records`;
    }
    const checked = [];
    for (const [index, record] of records.entries()) {
        const result = checkRecord(record);
        if (typeof result === "string")
            return `records[${index}]: ${result}`;
        checked.push(result);
    }
    return { name, type: type, ttl, records: checked };
}
function refuse(reason) {
    return { ok: false, reason };
}
/** Validates `GET /node/zones`: `{ zones: [{ apex, serial }] }` and nothing else. */
export function checkZoneList(value) {
    if (!isObject(value) || !hasOnlyKeys(value, ["zones"]) || !Array.isArray(value.zones)) {
        return refuse("the list must be { zones: [{ apex, serial }] }");
    }
    if (value.zones.length > MAX_LISTED_ZONES) {
        return refuse(`the list names more than ${MAX_LISTED_ZONES} zones`);
    }
    const zones = [];
    const seen = new Set();
    for (const [index, entry] of value.zones.entries()) {
        if (!isObject(entry) || !hasOnlyKeys(entry, ["apex", "serial"])) {
            return refuse(`zones[${index}] must be { apex, serial }`);
        }
        if (!isNodeApex(entry.apex))
            return refuse(`zones[${index}].apex isn't a normalized apex`);
        if (!isWholeNumber(entry.serial, 0, MAX_SOA_SERIAL)) {
            return refuse(`zones[${index}].serial isn't a SOA serial`);
        }
        if (seen.has(entry.apex))
            return refuse(`zones[${index}].apex appears twice`);
        seen.add(entry.apex);
        zones.push({ apex: entry.apex, serial: entry.serial });
    }
    return { ok: true, value: zones };
}
/**
 * Validates `GET /node/zones/:apex`: one whole zone. Every RRset is inside the apex, with a type
 * on the list, and the zone holds at most `MAX_RECORDS_PER_ZONE` records besides the apex `SOA`
 * and `NS`. The reason names the place, never the answer's own text.
 *
 * Stricter than the wire schema in one way: the zone must carry its apex `SOA` (one enabled
 * record, with the zone's serial) and an apex `NS` with an enabled record. Without them the diff
 * would delete the served ones, and the zone would stop resolving.
 */
export function checkZone(value) {
    if (!isObject(value) || !hasOnlyKeys(value, ["apex", "serial", "rrsets"])) {
        return refuse("the zone must be { apex, serial, rrsets }");
    }
    const { apex, serial, rrsets } = value;
    if (!isNodeApex(apex))
        return refuse("apex isn't a normalized apex");
    if (!isWholeNumber(serial, 0, MAX_SOA_SERIAL))
        return refuse("serial isn't a SOA serial");
    if (!Array.isArray(rrsets))
        return refuse("rrsets must be a list");
    const checked = [];
    const seen = new Set();
    let count = 0;
    for (const [index, entry] of rrsets.entries()) {
        const result = checkRrset(entry, apex);
        if (typeof result === "string")
            return refuse(`rrsets[${index}]: ${result}`);
        const key = `${result.name} ${result.type}`;
        if (seen.has(key))
            return refuse(`rrsets[${index}] appears twice`);
        seen.add(key);
        const apexSoaOrNs = result.name === `${apex}.` && (result.type === "SOA" || result.type === "NS");
        if (!apexSoaOrNs)
            count += result.records.length;
        checked.push(result);
    }
    if (count > MAX_RECORDS_PER_ZONE) {
        return refuse(`the zone holds more than ${MAX_RECORDS_PER_ZONE} records`);
    }
    const atApex = (type) => checked.find((r) => r.name === `${apex}.` && r.type === type);
    const soa = atApex("SOA")?.records ?? [];
    const [soaRecord] = soa;
    if (soa.length !== 1 || !soaRecord || soaRecord.disabled === true) {
        return refuse("the zone must have one enabled SOA record at its apex");
    }
    if (soaRecord.content.trim().split(/\s+/)[2] !== String(serial)) {
        return refuse("the SOA's serial isn't the zone's serial");
    }
    if (!atApex("NS")?.records.some((r) => r.disabled !== true)) {
        return refuse("the zone must have an enabled NS record at its apex");
    }
    return { ok: true, value: { apex, serial, rrsets: checked } };
}
function rrsetKey(name, type) {
    return `${name.toLowerCase()} ${type.toUpperCase()}`;
}
function recordsKey(records) {
    return JSON.stringify(records.map((r) => JSON.stringify([r.content, r.disabled === true])).sort());
}
function byNameThenType(a, b) {
    const left = `${a.name} ${a.type}`;
    const right = `${b.name} ${b.type}`;
    return left < right ? -1 : left > right ? 1 : 0;
}
/**
 * The changes that turn PowerDNS's RRsets (`live`) into the zone's (`desired`), for one atomic
 * `PATCH`: a `DELETE` for every RRset the zone no longer has, then a `REPLACE` for every RRset that
 * is new or changed. Deleting first lets a name swap a CNAME for other data in one `PATCH`.
 */
export function diffRrsets(desired, live) {
    const wanted = new Map(desired.map((rrset) => [rrsetKey(rrset.name, rrset.type), rrset]));
    const current = new Map(live.map((rrset) => [rrsetKey(rrset.name, rrset.type), rrset]));
    const deletes = [];
    const replaces = [];
    for (const [key, rrset] of current) {
        if (!wanted.has(key))
            deletes.push({ name: rrset.name, type: rrset.type, changetype: "DELETE" });
    }
    for (const [key, rrset] of wanted) {
        const now = current.get(key);
        if (now && now.ttl === rrset.ttl && recordsKey(now.records) === recordsKey(rrset.records)) {
            continue;
        }
        replaces.push({
            name: rrset.name,
            type: rrset.type,
            changetype: "REPLACE",
            ttl: rrset.ttl,
            records: rrset.records.map((r) => ({ content: r.content, disabled: r.disabled === true })),
        });
    }
    return [...deletes.sort(byNameThenType), ...replaces.sort(byNameThenType)];
}
export class AgentError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = "AgentError";
    }
}
const NODE_TOKEN = /dnssrv_node_[0-9a-f-]{36}_[0-9a-f]{64}/gi;
const REDACTED = "[redacted]";
/** Replaces each secret, and any node token, with `[redacted]`. */
export function scrubSecrets(text, secrets) {
    let scrubbed = text;
    for (const secret of secrets) {
        if (secret.length > 0)
            scrubbed = scrubbed.split(secret).join(REDACTED);
    }
    return scrubbed.replace(NODE_TOKEN, REDACTED);
}
/** One line of at most `max` characters. Scrub before this, so no secret is cut in half. */
function oneLine(text, max = 500) {
    const line = text.replace(/\p{Cc}+/gu, " ").trim();
    return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}
function describeError(error) {
    if (error instanceof AgentError)
        return error.message;
    if (!(error instanceof Error))
        return "an unknown error";
    const cause = error.cause instanceof Error ? ` (${error.cause.message})` : "";
    return `${error.name}: ${error.message}${cause}`;
}
/** How long one request may take before it counts as a network error. */
export const DEFAULT_TIMEOUT_MS = 30_000;
/** The largest body the agent reads. */
export const MAX_BODY_BYTES = 32 * 1024 * 1024;
/**
 * Reads and parses a JSON body of at most `MAX_BODY_BYTES`. A larger declared `Content-Length`
 * is refused unread, and a larger stream is cancelled as soon as it passes the limit.
 */
async function readJson(res) {
    const tooLarge = { ok: false, reason: "is larger than 32 MiB" };
    if (Number(res.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
        await res.body?.cancel().catch(() => undefined);
        return tooLarge;
    }
    // A read that fails (a timeout, a dropped connection) throws, as the request itself does.
    const chunks = [];
    const reader = res.body?.getReader();
    let size = 0;
    for (let read = await reader?.read(); read && !read.done; read = await reader?.read()) {
        size += read.value.byteLength;
        if (size > MAX_BODY_BYTES) {
            await reader?.cancel().catch(() => undefined);
            return tooLarge;
        }
        chunks.push(read.value);
    }
    try {
        return { ok: true, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
    }
    catch {
        return { ok: false, reason: "isn't JSON" };
    }
}
function checkPdnsZones(value) {
    if (!Array.isArray(value))
        return null;
    const zones = [];
    for (const entry of value) {
        if (!isObject(entry))
            return null;
        const { id, name, serial } = entry;
        if (typeof id !== "string" || typeof name !== "string" || !name.endsWith("."))
            return null;
        if (!isWholeNumber(serial, 0, MAX_SOA_SERIAL))
            return null;
        zones.push({ id, apex: name.slice(0, -1).toLowerCase(), serial });
    }
    return zones;
}
function checkPdnsRrsets(value) {
    if (!isObject(value) || !Array.isArray(value.rrsets))
        return null;
    const rrsets = [];
    for (const entry of value.rrsets) {
        if (!isObject(entry) || !Array.isArray(entry.records))
            return null;
        const { name, type, ttl } = entry;
        if (typeof name !== "string" || typeof type !== "string")
            return null;
        if (!isWholeNumber(ttl, 0, MAX_SOA_SERIAL))
            return null;
        const records = [];
        for (const record of entry.records) {
            if (!isObject(record) || typeof record.content !== "string")
                return null;
            records.push({ content: record.content, disabled: record.disabled === true });
        }
        rrsets.push({ name, type, ttl, records });
    }
    return rrsets;
}
/** A client for the node's PowerDNS HTTP API. Every request carries the API key header. */
export function createPdnsClient(options) {
    const zonesUrl = `${options.baseUrl.replace(/\/+$/, "")}/api/v1/servers/localhost/zones`;
    const zoneUrl = (id) => `${zonesUrl}/${encodeURIComponent(id)}`;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const scrub = (text) => scrubSecrets(text, [options.apiKey]);
    async function call(action, method, url, body) {
        try {
            const res = await options.fetch(url, {
                method,
                headers: {
                    Accept: "application/json",
                    "X-API-Key": options.apiKey,
                    ...(body === undefined ? {} : { "Content-Type": "application/json" }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
                redirect: "manual",
                signal: AbortSignal.timeout(timeoutMs),
            });
            return { status: res.status, body: await readJson(res) };
        }
        catch (error) {
            throw new AgentError("pdns_unreachable", scrub(`PowerDNS didn't answer to ${action}: ${describeError(error)}`));
        }
    }
    function refused(action, answer) {
        const { body } = answer;
        const said = body.ok && isObject(body.json) && typeof body.json.error === "string"
            ? `: ${body.json.error}`
            : "";
        return new AgentError("pdns_error", scrub(`PowerDNS refused to ${action} (HTTP ${answer.status}${said}).`));
    }
    function invalid(action) {
        return new AgentError("pdns_invalid_response", `PowerDNS answered ${action} with something that isn't its zone API's JSON.`);
    }
    const ok = (status) => status >= 200 && status < 300;
    return {
        async listZones() {
            const action = "list its zones";
            const answer = await call(action, "GET", zonesUrl);
            if (!ok(answer.status))
                throw refused(action, answer);
            const zones = answer.body.ok ? checkPdnsZones(answer.body.json) : null;
            if (!zones)
                throw invalid(action);
            return zones;
        },
        async createZone(apex, rrsets) {
            const action = `create zone ${apex}`;
            const answer = await call(action, "POST", zonesUrl, {
                name: `${apex}.`,
                kind: "Native",
                soa_edit_api: "",
                // The apex NS comes in the RRsets; PowerDNS refuses names here beside it.
                nameservers: [],
                rrsets: rrsets.map((r) => ({
                    name: r.name,
                    type: r.type,
                    ttl: r.ttl,
                    records: r.records.map((rec) => ({
                        content: rec.content,
                        disabled: rec.disabled === true,
                    })),
                })),
            });
            if (!ok(answer.status))
                throw refused(action, answer);
        },
        async disableSoaEditApi(apex) {
            const action = `turn SOA-EDIT-API off for ${apex}`;
            const answer = await call(action, "PUT", zoneUrl(`${apex}.`), { soa_edit_api: "" });
            if (!ok(answer.status))
                throw refused(action, answer);
        },
        async getRrsets(apex) {
            const action = `read zone ${apex}`;
            const answer = await call(action, "GET", zoneUrl(`${apex}.`));
            if (answer.status === 404)
                return null;
            if (!ok(answer.status))
                throw refused(action, answer);
            const rrsets = answer.body.ok ? checkPdnsRrsets(answer.body.json) : null;
            if (!rrsets)
                throw invalid(action);
            return rrsets;
        },
        async patchRrsets(apex, changes) {
            const action = `change zone ${apex}`;
            const answer = await call(action, "PATCH", zoneUrl(`${apex}.`), { rrsets: changes });
            if (!ok(answer.status))
                throw refused(action, answer);
        },
        async deleteZone(id) {
            const action = `delete zone ${id}`;
            const answer = await call(action, "DELETE", zoneUrl(id));
            if (answer.status !== 404 && !ok(answer.status))
                throw refused(action, answer);
        },
    };
}
export const INITIAL_SYNC_STATE = Object.freeze({
    etag: null,
    list: null,
    wipePulls: 0,
});
/** An `ETag` worth sending back: quoted, printable and short. */
const ETAG = /^(?:W\/)?"[!#-~]{0,128}"$/;
function parseRetryAfter(value) {
    if (value === null || !/^\d{1,6}$/.test(value.trim()))
        return undefined;
    return Math.min(300, Math.max(1, Number(value.trim())));
}
/**
 * One sync pass: list the node's zones, fetch each zone whose serial differs from PowerDNS's,
 * create it whole or change it with one `PATCH`, then delete the zones the list leaves out.
 *
 * It never throws. A failure before the list is validated changes nothing; a failure on one zone
 * leaves that zone as PowerDNS has it and goes on with the others, except a `401`, which stops the
 * pass before any delete.
 */
export async function syncOnce(deps, state) {
    const log = (message) => {
        const line = oneLine(scrubSecrets(message, [deps.token, deps.apiKey]));
        deps.log(`${deps.clock.now().toISOString()} ${line}`);
    };
    try {
        return await runPass(deps, state, log);
    }
    catch (error) {
        log(`The sync pass stopped on an unexpected error: ${describeError(error)}`);
        return { state, changed: [], error: "internal_error", wipeDeferred: false, backOff: true };
    }
}
async function runPass(deps, state, log) {
    const base = `${deps.dnssrvUrl.replace(/\/+$/, "")}/m/dnssrv/node/zones`;
    const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    async function get(url, extra = {}) {
        try {
            const res = await deps.fetch(url, {
                method: "GET",
                headers: { Accept: "application/json", Authorization: `Bearer ${deps.token}`, ...extra },
                redirect: "manual",
                signal: AbortSignal.timeout(timeoutMs),
            });
            return {
                ok: true,
                value: { status: res.status, headers: res.headers, body: await readJson(res) },
            };
        }
        catch (error) {
            return {
                ok: false,
                error: "dnssrv_unreachable",
                message: `DNSSrv didn't answer: ${describeError(error)}`,
            };
        }
    }
    /** The failures both routes share, or `null` for a `200`. */
    function httpFailure(status, headers, body) {
        const retryAfterSeconds = parseRetryAfter(headers.get("retry-after"));
        if (status === 401) {
            return {
                ok: false,
                error: "token_rejected",
                message: 'DNSSrv refused the node token (HTTP 401). Rotate the token under "Your nameservers" and set the new one on the node.',
            };
        }
        if (status === 503) {
            const updating = body.ok &&
                isObject(body.json) &&
                isObject(body.json.error) &&
                body.json.error.code === "zone_updating";
            if (updating) {
                return {
                    ok: false,
                    error: "zone_updating",
                    retryAfterSeconds,
                    message: "DNSSrv is updating the zone (HTTP 503); it is fetched again on the next pull.",
                };
            }
        }
        if (status >= 500) {
            return {
                ok: false,
                error: "dnssrv_unavailable",
                retryAfterSeconds,
                message: `DNSSrv answered HTTP ${status}.`,
            };
        }
        if (status !== 200) {
            return {
                ok: false,
                error: "unexpected_status",
                message: `DNSSrv answered HTTP ${status}, which the agent doesn't expect.`,
            };
        }
        return null;
    }
    async function pullList() {
        const cached = state.etag !== null && state.list !== null ? { etag: state.etag, list: state.list } : null;
        const answer = await get(base, cached ? { "If-None-Match": cached.etag } : {});
        if (!answer.ok)
            return answer;
        const { status, headers, body } = answer.value;
        if (status === 304) {
            if (cached)
                return { ok: true, value: cached };
            return {
                ok: false,
                error: "invalid_response",
                message: "DNSSrv answered 304 to a list it never sent.",
            };
        }
        if (status === 429) {
            return {
                ok: false,
                error: "rate_limited",
                retryAfterSeconds: parseRetryAfter(headers.get("retry-after")),
                message: "DNSSrv asked the node to list its zones less often (HTTP 429).",
            };
        }
        const failed = httpFailure(status, headers, body);
        if (failed)
            return failed;
        if (!body.ok) {
            return { ok: false, error: "invalid_response", message: `DNSSrv's list ${body.reason}.` };
        }
        const checked = checkZoneList(body.json);
        if (!checked.ok) {
            return {
                ok: false,
                error: "invalid_response",
                message: `DNSSrv's list was refused: ${checked.reason}.`,
            };
        }
        const etag = headers.get("etag");
        return {
            ok: true,
            value: { list: checked.value, etag: etag && ETAG.test(etag) ? etag : null },
        };
    }
    async function fetchZone(apex) {
        const answer = await get(`${base}/${encodeURIComponent(apex)}`);
        if (!answer.ok)
            return answer;
        const { status, headers, body } = answer.value;
        if (status === 404) {
            return {
                ok: false,
                error: "zone_not_found",
                message: "DNSSrv no longer serves it; it is deleted when a list leaves it out.",
            };
        }
        const failed = httpFailure(status, headers, body);
        if (failed)
            return failed;
        if (!body.ok) {
            return { ok: false, error: "invalid_response", message: `The zone ${body.reason}.` };
        }
        const checked = checkZone(body.json);
        if (!checked.ok) {
            return {
                ok: false,
                error: "invalid_response",
                message: `The zone was refused: ${checked.reason}.`,
            };
        }
        if (checked.value.apex !== apex) {
            return {
                ok: false,
                error: "invalid_response",
                message: "DNSSrv answered with another zone.",
            };
        }
        return { ok: true, value: checked.value };
    }
    const pdns = createPdnsClient({
        fetch: deps.fetch,
        baseUrl: deps.pdnsUrl,
        apiKey: deps.apiKey,
        timeoutMs,
    });
    /** Creates a new zone whole, or changes one PowerDNS has with one `PATCH`; says what it did. */
    async function applyZone(zone, exists) {
        if (!exists) {
            await pdns.createZone(zone.apex, zone.rrsets);
            // Served whole from here, and the POST already turned SOA-EDIT-API off: a failed PUT
            // still leaves the zone changed.
            const done = `created with ${zone.rrsets.length} RRsets`;
            try {
                await pdns.disableSoaEditApi(zone.apex);
            }
            catch (failure) {
                return { done, failure };
            }
            return { done };
        }
        // Also on a zone the agent didn't create, or whose SOA-EDIT-API was turned back on.
        await pdns.disableSoaEditApi(zone.apex);
        const live = await pdns.getRrsets(zone.apex);
        if (live === null) {
            throw new AgentError("pdns_error", `PowerDNS doesn't have zone ${zone.apex}.`);
        }
        const changes = diffRrsets(zone.rrsets, live);
        if (changes.length > 0)
            await pdns.patchRrsets(zone.apex, changes);
        return { done: `${changes.length} RRset changes` };
    }
    // 1. The list. Nothing in PowerDNS changes until it is validated.
    const listed = await pullList();
    if (!listed.ok) {
        log(`Nothing changed: ${listed.message}`);
        return {
            state,
            changed: [],
            error: listed.error,
            retryAfterSeconds: listed.retryAfterSeconds,
            wipeDeferred: false,
            backOff: listed.error !== "rate_limited",
        };
    }
    // A valid list ends any run of lists that would delete every zone, unless it is one itself.
    const next = { etag: listed.value.etag, list: listed.value.list, wipePulls: 0 };
    // 2. What PowerDNS serves now.
    let local;
    try {
        local = await pdns.listZones();
    }
    catch (error) {
        const code = error instanceof AgentError ? error.code : "pdns_error";
        log(`Nothing changed: ${describeError(error)}`);
        return { state: next, changed: [], error: code, wipeDeferred: false, backOff: true };
    }
    const wanted = new Map(listed.value.list.map((z) => [z.apex, z.serial]));
    const served = new Map(local.map((z) => [z.apex, z]));
    const gone = local.filter((z) => !wanted.has(z.apex)).sort((a, b) => (a.apex < b.apex ? -1 : 1));
    // 3. A list that would delete every zone waits for a second pull in a row.
    if (local.length > 0 && gone.length === local.length && state.wipePulls < 1) {
        log(`DNSSrv's list would delete every zone this node serves (${local.length}); nothing changed. It is applied if the next pull returns it again.`);
        return {
            state: { ...next, wipePulls: state.wipePulls + 1 },
            changed: [],
            wipeDeferred: true,
            backOff: false,
        };
    }
    const changed = [];
    let error;
    let retryAfterSeconds;
    let backOff = false;
    /**
     * Whether a zone fetch failed with a `5xx` or no answer, and whether any listed zone was already
     * current (its serial matches, so it isn't fetched) or fetched.
     */
    let dnssrvDown = false;
    let currentOrFetched = false;
    /** Records one zone's PowerDNS failure; only an unreachable PowerDNS slows the next pull. */
    const pdnsFailed = (failure) => {
        const code = failure instanceof AgentError ? failure.code : "pdns_error";
        error ??= code;
        if (code === "pdns_unreachable")
            backOff = true;
    };
    // 4. Each zone whose serial differs, fetched, then created whole or changed with one PATCH.
    for (const apex of [...wanted.keys()].sort()) {
        const serial = wanted.get(apex);
        if (served.get(apex)?.serial === serial) {
            currentOrFetched = true;
            continue;
        }
        const fetched = await fetchZone(apex);
        if (!fetched.ok) {
            log(`Zone ${apex} not changed: ${fetched.message}`);
            if (fetched.retryAfterSeconds !== undefined) {
                retryAfterSeconds = Math.max(retryAfterSeconds ?? 0, fetched.retryAfterSeconds);
            }
            if (fetched.error === "token_rejected") {
                return {
                    state: next,
                    changed,
                    error: "token_rejected",
                    retryAfterSeconds,
                    wipeDeferred: false,
                    backOff: true,
                };
            }
            if (fetched.error === "dnssrv_unavailable" || fetched.error === "dnssrv_unreachable") {
                dnssrvDown = true;
            }
            error ??= fetched.error;
            continue;
        }
        currentOrFetched = true;
        try {
            const { done, failure } = await applyZone(fetched.value, served.has(apex));
            changed.push(apex);
            log(`Zone ${apex} now serves serial ${fetched.value.serial} (${done}).`);
            if (failure !== undefined) {
                pdnsFailed(failure);
                log(`Zone ${apex}: ${describeError(failure)}`);
            }
        }
        catch (failure) {
            pdnsFailed(failure);
            log(`Zone ${apex} not changed: ${describeError(failure)}`);
        }
    }
    // 5. The zones the list leaves out.
    for (const zone of gone) {
        try {
            await pdns.deleteZone(zone.id);
            changed.push(zone.apex);
            log(`Zone ${zone.apex} deleted: DNSSrv no longer lists it.`);
        }
        catch (failure) {
            pdnsFailed(failure);
            log(`Zone ${zone.apex} not deleted: ${describeError(failure)}`);
        }
    }
    // DNSSrv lists the zones but can't send any, and none was already current: wait longer, as when
    // the list fails.
    if (dnssrvDown && !currentOrFetched)
        backOff = true;
    return { state: next, changed, error, retryAfterSeconds, wipeDeferred: false, backOff };
}
export const DEFAULT_PDNS_URL = "http://pdns:8081";
export const DEFAULT_PULL_SECONDS = 30;
export const MIN_PULL_SECONDS = 15;
export const MAX_PULL_SECONDS = 300;
const NODE_TOKEN_SHAPE = /^dnssrv_node_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_[0-9a-f]{64}$/i;
/** Visible ASCII, so the key goes into a header as it is. */
const API_KEY_SHAPE = /^[!-~]{1,512}$/;
/** An address with one of `protocols`, no credentials, query or fragment, and no trailing slash. */
function checkAddress(value, protocols) {
    if (!URL.canParse(value))
        return null;
    const url = new URL(value);
    if (!protocols.includes(url.protocol) || url.username !== "" || url.password !== "")
        return null;
    if (url.search !== "" || url.hash !== "")
        return null;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}
/**
 * Reads the agent's config. Each bad value is named with what to do about it; no message repeats
 * a value, so a secret pasted into the wrong variable is never printed.
 */
export function readConfig(env) {
    const problems = [];
    const value = (name) => env[name]?.trim() ?? "";
    const rawUrl = value("DNSSRV_URL");
    const dnssrvUrl = rawUrl === "" ? null : checkAddress(rawUrl, ["https:"]);
    if (rawUrl === "") {
        problems.push("DNSSRV_URL is not set. Set it to the OpsCrew dashboard's address, such as https://dashboard.example.net.");
    }
    else if (dnssrvUrl === null) {
        problems.push("DNSSRV_URL must be the OpsCrew dashboard's https address, such as https://dashboard.example.net, with no user, password or query.");
    }
    const token = value("DNSSRV_NODE_TOKEN");
    if (token === "") {
        problems.push('DNSSRV_NODE_TOKEN is not set. Copy the node\'s token from "Your nameservers" in the OpsCrew dashboard (rotate it there if it was lost).');
    }
    else if (!NODE_TOKEN_SHAPE.test(token)) {
        problems.push('DNSSRV_NODE_TOKEN isn\'t a node token (dnssrv_node_...). Copy it again from "Your nameservers" in the OpsCrew dashboard, or rotate it there and set the new one.');
    }
    const apiKey = value("PDNS_AUTH_API_KEY");
    if (apiKey === "") {
        problems.push("PDNS_AUTH_API_KEY is not set. The DNS node template generates it; deploy the node again.");
    }
    else if (!API_KEY_SHAPE.test(apiKey)) {
        problems.push("PDNS_AUTH_API_KEY must be printable ASCII with no spaces, at most 512 characters. Deploy the node again to generate a new one.");
    }
    const rawPdnsUrl = value("PDNS_AUTH_API_URL");
    const pdnsUrl = rawPdnsUrl === "" ? DEFAULT_PDNS_URL : checkAddress(rawPdnsUrl, ["http:", "https:"]);
    if (pdnsUrl === null) {
        problems.push(`PDNS_AUTH_API_URL must be PowerDNS's http address on the node's network, such as ${DEFAULT_PDNS_URL} (the default when it is unset).`);
    }
    const rawSeconds = value("DNSSRV_PULL_SECONDS");
    const pullSeconds = rawSeconds === "" ? DEFAULT_PULL_SECONDS : Number(rawSeconds);
    if ((rawSeconds !== "" && !/^\d{1,3}$/.test(rawSeconds)) ||
        !isWholeNumber(pullSeconds, MIN_PULL_SECONDS, MAX_PULL_SECONDS)) {
        problems.push(`DNSSRV_PULL_SECONDS must be a whole number of seconds from ${MIN_PULL_SECONDS} to ${MAX_PULL_SECONDS} (default ${DEFAULT_PULL_SECONDS}).`);
    }
    if (problems.length > 0 || dnssrvUrl === null || pdnsUrl === null) {
        return { ok: false, reason: problems.join(" ") };
    }
    return { ok: true, value: { dnssrvUrl, token, apiKey, pdnsUrl, pullSeconds } };
}
// -----------------------------------------------------------------------------------------------
// The report
// -----------------------------------------------------------------------------------------------
/** The longest the agent goes without reporting. */
export const REPORT_EVERY_MS = 5 * 60_000;
/**
 * Reads back the serials PowerDNS serves for the zones in DNSSrv's last valid list (`listed`; none
 * before the first) and sends them to DNSSrv with the last failure's code. When PowerDNS doesn't
 * answer, it reports no serials and PowerDNS's code. Says whether DNSSrv took the report.
 */
async function sendReport(deps, listed, lastError) {
    const serials = {};
    let count = 0;
    let error = lastError;
    try {
        const wanted = new Set(listed?.map((z) => z.apex));
        for (const zone of await deps.pdns.listZones()) {
            if (!wanted.has(zone.apex))
                continue;
            serials[zone.apex] = zone.serial;
            count += 1;
        }
    }
    catch (failure) {
        error = failure instanceof AgentError ? failure.code : "pdns_error";
        deps.log(`The report carries no serials: ${describeError(failure)}`);
    }
    const url = `${deps.dnssrvUrl}/m/dnssrv/node/report`;
    try {
        const res = await deps.fetch(url, {
            method: "POST",
            headers: {
                Accept: "application/json",
                Authorization: `Bearer ${deps.token}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(error === undefined ? { serials } : { serials, error }),
            redirect: "manual",
            signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
        });
        await res.body?.cancel().catch(() => undefined);
        if (res.status >= 200 && res.status < 300) {
            deps.log(`Reported the serials of ${count} zones to DNSSrv.`);
            return true;
        }
        deps.log(res.status === 401
            ? 'DNSSrv refused the report (HTTP 401). Rotate the token under "Your nameservers" and set the new one on the node.'
            : `DNSSrv refused the report (HTTP ${res.status}); it is sent again later.`);
    }
    catch (failure) {
        deps.log(`DNSSrv didn't take the report: ${describeError(failure)}`);
    }
    return false;
}
// -----------------------------------------------------------------------------------------------
// The loop
// -----------------------------------------------------------------------------------------------
/** The longest wait between two pulls, or two report attempts, after failures. */
export const MAX_BACKOFF_MS = 5 * 60_000;
/** The wait after `failures` failures in a row: the interval, doubled each time, up to 5 min. */
export function backoffMs(failures, pullSeconds) {
    return Math.min(MAX_BACKOFF_MS, pullSeconds * 1000 * 2 ** Math.min(failures, 16));
}
/** Waits `ms`, or less when `signal` aborts; never throws. */
export function sleep(ms, signal) {
    return delay(ms, undefined, { signal }).catch(() => undefined);
}
/**
 * Pulls until `signal` aborts. A pass that failed as a whole (`SyncResult.backOff`) waits longer
 * each time, up to 5 minutes; every pass waits at least as long as DNSSrv's `Retry-After`. A pass
 * that changed a zone is reported at once, and a report goes at least every 5 minutes. The waits
 * run on the monotonic clock, so a wall clock that steps doesn't stall them.
 */
export async function runAgent(deps) {
    const { config, clock, signal } = deps;
    const log = (message) => {
        const line = oneLine(scrubSecrets(message, [config.token, config.apiKey]));
        deps.log(`${clock.now().toISOString()} ${line}`);
    };
    const syncDeps = {
        fetch: deps.fetch,
        clock,
        log: deps.log,
        dnssrvUrl: config.dnssrvUrl,
        token: config.token,
        pdnsUrl: config.pdnsUrl,
        apiKey: config.apiKey,
    };
    const reportDeps = {
        fetch: deps.fetch,
        pdns: createPdnsClient({ fetch: deps.fetch, baseUrl: config.pdnsUrl, apiKey: config.apiKey }),
        dnssrvUrl: config.dnssrvUrl,
        token: config.token,
        log,
    };
    const now = () => clock.monotonicMs();
    let state = INITIAL_SYNC_STATE;
    let lastError;
    let pullFailures = 0;
    let reportFailures = 0;
    let nextPullAt = now();
    // The first report goes right after the first pass.
    let nextReportAt = now();
    log(`The agent started; it pulls every ${config.pullSeconds} s.`);
    while (!signal.aborted) {
        if (now() >= nextPullAt) {
            const result = await syncOnce(syncDeps, state);
            state = result.state;
            lastError = result.error;
            pullFailures = result.backOff ? pullFailures + 1 : 0;
            let waitMs = backoffMs(pullFailures, config.pullSeconds);
            if (result.retryAfterSeconds !== undefined) {
                waitMs = Math.max(waitMs, result.retryAfterSeconds * 1000);
            }
            nextPullAt = now() + waitMs;
            if (result.error !== undefined) {
                log(`The pass failed (${result.error}); next pull in ${waitMs / 1000} s.`);
            }
            if (result.changed.length > 0)
                nextReportAt = now();
        }
        if (now() >= nextReportAt) {
            if (await sendReport(reportDeps, state.list, lastError)) {
                reportFailures = 0;
                nextReportAt = now() + REPORT_EVERY_MS;
            }
            else {
                reportFailures += 1;
                nextReportAt = now() + backoffMs(reportFailures, config.pullSeconds);
            }
        }
        if (signal.aborted)
            break;
        await deps.sleep(Math.max(0, Math.min(nextPullAt, nextReportAt) - now()), signal);
    }
    log("The agent stopped.");
}
/** Reads the config and runs the agent until `SIGTERM` or `SIGINT`; returns the exit code. */
export async function main(options) {
    const stamp = () => options.clock.now().toISOString();
    const config = readConfig(options.env);
    if (!config.ok) {
        options.log(`${stamp()} The agent can't start: ${config.reason}`);
        return 1;
    }
    const controller = new AbortController();
    options.signals.once("SIGTERM", () => controller.abort());
    options.signals.once("SIGINT", () => controller.abort());
    try {
        await runAgent({ ...options, config: config.value, signal: controller.signal });
        return 0;
    }
    catch (error) {
        const message = scrubSecrets(describeError(error), [config.value.token, config.value.apiKey]);
        options.log(`${stamp()} The agent stopped on an unexpected error: ${oneLine(message)}`);
        return 1;
    }
}
function isEntryPoint() {
    const script = process.argv[1];
    return script !== undefined && import.meta.url === pathToFileURL(script).href;
}
if (isEntryPoint()) {
    void main({
        env: process.env,
        fetch: (url, init) => fetch(url, init),
        clock: { now: () => new Date(), monotonicMs: () => performance.now() },
        log: (line) => process.stdout.write(`${line}\n`),
        sleep,
        signals: process,
    }).then((code) => {
        process.exitCode = code;
    });
}
