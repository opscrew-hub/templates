#!/usr/bin/env node
/**
 * OpsCrew's radio agent for RadioSrv, built into this one file with Rolldown; don't edit it by hand.
 * Every 60 seconds it reads the station's public status with no credential, Icecast's
 * (/status-json.xsl) or AzuraCast's now playing (/api/nowplaying, the station with the lowest id)
 * and that station's Icecast (/listen/<station>/status-json.xsl), follows no redirect, and posts one heartbeat to RadioSrv on the OpsCrew dashboard with the
 * project's agent token. It only reads, and only calls out.
 *
 * Run it with Node.js 22.18 or later: `node opscrew-radio-agent.mjs`. Its settings come from the
 * environment: OPSCREW_RADIOSRV_URL, OPSCREW_RADIO_STATION_ID and OPSCREW_RADIO_AGENT_TOKEN;
 * optionally OPSCREW_RADIO_STACK (icecast, the default, or azuracast) and the stack's address,
 * OPSCREW_RADIO_ICECAST_URL (default http://app:8000) or OPSCREW_RADIO_AZURACAST_URL (default
 * http://app).
 */
import { setTimeout } from "node:timers/promises";
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/util.js
function jsonStringifyReplacer(_, value) {
	if (typeof value === "bigint") return value.toString();
	return value;
}
var Cached = class {
	constructor(getter) {
		this._getter = getter;
		this._value = void 0;
	}
	get value() {
		const getter = this._getter;
		if (getter !== void 0) {
			this._value = getter();
			this._getter = void 0;
		}
		return this._value;
	}
};
function cached(getter) {
	return new Cached(getter);
}
function cleanRegex(source) {
	const start = source.startsWith("^") ? 1 : 0;
	const end = source.endsWith("$") ? source.length - 1 : source.length;
	return source.slice(start, end);
}
function assignProp(target, prop, value) {
	Object.defineProperty(target, prop, {
		value,
		writable: true,
		enumerable: true,
		configurable: true
	});
}
const captureStackTrace = "captureStackTrace" in Error ? Error.captureStackTrace : (..._args) => {};
function isObject(data) {
	return typeof data === "object" && data !== null && !Array.isArray(data);
}
function escapeRegex(str) {
	return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function clone(inst, def, params) {
	const cl = new inst._zod.constr(def ?? inst._zod.def);
	if (!def || params?.parent) cl._zod.parent = inst;
	return cl;
}
function normalizeParams(_params) {
	const params = _params;
	if (!params) return {};
	if (typeof params === "string") return { error: () => params };
	if (params?.message !== void 0) {
		if (params?.error !== void 0) throw new Error("Cannot specify both `message` and `error` params");
		params.error = params.message;
	}
	delete params.message;
	if (typeof params.error === "string") return {
		...params,
		error: () => params.error
	};
	return params;
}
function optionalKeys(shape) {
	return Object.keys(shape).filter((k) => {
		return shape[k]._zod.optin !== void 0 && shape[k]._zod.optout === "optional";
	});
}
const NUMBER_FORMAT_RANGES = (() => ({
	safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
	int32: [-0x80000000, 0x7fffffff],
	uint32: [0, 0xffffffff],
	float32: [-34028234663852886e22, 34028234663852886e22],
	float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
}))();
function aborted(x, startIndex = 0) {
	if (x.aborted === true) return true;
	for (let i = startIndex; i < x.issues.length; i++) if (x.issues[i]?.continue !== true) return true;
	return false;
}
function explicitlyAborted(x, startIndex = 0) {
	if (x.aborted === true) return true;
	for (let i = startIndex; i < x.issues.length; i++) if (x.issues[i]?.continue === false) return true;
	return false;
}
function prefixIssues(path, issues) {
	return issues.map((iss) => {
		var _a;
		(_a = iss).path ?? (_a.path = []);
		iss.path.unshift(path);
		return iss;
	});
}
function unwrapMessage(message) {
	return typeof message === "string" ? message : message?.message;
}
function sizeCaps(defChecks) {
	const caps = [];
	for (const ch of defChecks ?? []) {
		const d = ch._zod.def;
		if (!/_(length|size)$|_equals$/.test(d.check)) break;
		const max = d.maximum ?? d.length ?? d.size;
		if (max >= 0) caps.push([max, ch]);
	}
	return caps;
}
function attachSchema(issues, start, inst) {
	var _a;
	for (let i = start; i < issues.length; i++) (_a = issues[i]).schema ?? (_a.schema = inst);
}
function finalizeIssue(iss, ctx, config) {
	var _a;
	const traits = iss.inst?._zod?.traits;
	if (traits?.has("$ZodType")) {
		if (traits.has("$ZodCheck")) (_a = iss).schema ?? (_a.schema = iss.inst);
		else iss.schema = iss.inst;
	}
	const schemaError = iss.schema !== iss.inst ? iss.schema?._zod.def?.error : void 0;
	const message = iss.message ? iss.message : unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(schemaError?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config.customError?.(iss)) ?? unwrapMessage(config.localeError?.(iss)) ?? "Invalid input";
	const full = {};
	for (const k of Object.keys(iss)) {
		if (k === "inst" || k === "schema" || k === "continue" || k === "input" || k === "__proto__") continue;
		full[k] = iss[k];
	}
	full.path ?? (full.path = []);
	full.message = message;
	if (ctx?.reportInput) full.input = iss.input;
	return full;
}
function members(proto, table) {
	for (const key in table) {
		const desc = Object.getOwnPropertyDescriptor(table, key);
		if (desc.get) Object.defineProperty(proto, key, {
			...desc,
			enumerable: false
		});
		else defineBound(proto, key, desc.value);
	}
}
function own(inst, key, value, enumerable = true) {
	Object.defineProperty(inst, key, {
		configurable: true,
		writable: true,
		enumerable,
		value
	});
	return value;
}
function hide(inst, key, value) {
	return own(inst, key, value, false);
}
function defineBound(proto, key, fn) {
	Object.defineProperty(proto, key, {
		configurable: true,
		get() {
			return this == null ? fn : own(this, key, fn.bind(this));
		},
		set(value) {
			own(this, key, value);
		}
	});
}
function claim(inst, sentinel) {
	const proto = Object.getPrototypeOf(inst);
	return sentinel in proto ? void 0 : proto;
}
let installing;
let broke = false;
const breaker = {
	configurable: true,
	get() {
		broke = true;
	}
};
function defineLazyInternal(inst, key, compute) {
	const proto = Object.getPrototypeOf(inst._zod);
	if (key in proto && installing !== inst._zod) {
		installing = void 0;
		return;
	}
	installing = inst._zod;
	Object.defineProperty(proto, key, {
		configurable: true,
		get() {
			Object.defineProperty(this, key, breaker);
			const outer = broke;
			broke = false;
			try {
				const value = compute(this);
				if (broke) delete this[key];
				else Object.defineProperty(this, key, {
					configurable: true,
					writable: true,
					value
				});
				broke = broke || outer;
				return value;
			} catch (err) {
				delete this[key];
				broke = broke || outer;
				throw err;
			}
		},
		set(value) {
			Object.defineProperty(this, key, {
				configurable: true,
				writable: true,
				value
			});
		}
	});
}
function installLazyProp(inst, key, make, enumerable) {
	const proto = claim(inst, key);
	if (!proto) return;
	Object.defineProperty(proto, key, {
		configurable: true,
		get() {
			const desc = {
				configurable: true,
				writable: true,
				enumerable,
				value: void 0
			};
			Object.defineProperty(this, key, desc);
			desc.value = make(this);
			Object.defineProperty(this, key, desc);
			return desc.value;
		},
		set(value) {
			Object.defineProperty(this, key, {
				configurable: true,
				writable: true,
				enumerable,
				value
			});
		}
	});
}
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/core.js
var _a;
const _zodDesc = {
	value: void 0,
	enumerable: false
};
let _E = "captureStackTrace" in Error ? Error : null;
function newError(Definition) {
	const E = _E;
	if (E) {
		const saved = E.stackTraceLimit;
		if (typeof saved === "number") {
			try {
				E.stackTraceLimit = 0;
			} catch {
				_E = null;
				return new Definition();
			}
			try {
				return new Definition();
			} finally {
				E.stackTraceLimit = saved;
			}
		}
	}
	return new Definition();
}
function $constructor(name, initializer, proto, params) {
	const zodProto = {};
	function Internals(def) {
		this.def = def;
		this.constr = _;
		this.traits = new Set();
	}
	Internals.prototype = zodProto;
	const protoMembers = proto;
	const initialized = protoMembers && new WeakSet();
	function init(inst, def) {
		if (!inst._zod) {
			_zodDesc.value = new Internals(def);
			try {
				Object.defineProperty(inst, "_zod", _zodDesc);
			} finally {
				_zodDesc.value = void 0;
			}
		} else if (inst._zod.traits.has(name)) return;
		inst._zod.traits.add(name);
		initializer(inst, def);
		if (initialized) {
			const own = Object.getPrototypeOf(inst);
			const ctorProto = inst._zod.constr.prototype;
			let up = own;
			while (up && up !== ctorProto) up = Object.getPrototypeOf(up);
			const target = up ?? own;
			if (!initialized.has(target)) {
				initialized.add(target);
				members(target, protoMembers);
			}
		}
		const proto = _.prototype;
		for (const k in proto) {
			if (!Object.prototype.hasOwnProperty.call(proto, k)) continue;
			if (!(k in inst)) inst[k] = proto[k].bind(inst);
		}
	}
	const Parent = params?.Parent ?? Object;
	class Definition extends Parent {}
	Object.defineProperty(Definition, "name", { value: name });
	function _(def) {
		const inst = params?.Parent ? newError(Definition) : this;
		init(inst, def);
		const deferred = inst._zod.deferred;
		if (deferred) {
			for (const fn of deferred) fn();
			inst._zod.deferred = void 0;
		}
		const pp = globalThis.__zod_globalConfig?.postProcessor;
		if (pp) pp(inst);
		return inst;
	}
	Object.defineProperty(_, "init", { value: init });
	Object.defineProperty(_, Symbol.hasInstance, { value: (inst) => {
		if (params?.Parent && inst instanceof params.Parent) return true;
		return inst?._zod?.traits?.has(name);
	} });
	Object.defineProperty(_, "name", { value: name });
	return _;
}
var $ZodAsyncError = class extends Error {
	constructor() {
		super(`Encountered Promise during synchronous parse. Use .parseAsync() instead.`);
	}
};
(_a = globalThis).__zod_globalConfig ?? (_a.__zod_globalConfig = {});
const globalConfig = globalThis.__zod_globalConfig;
function config(newConfig) {
	if (newConfig) Object.assign(globalConfig, newConfig);
	return globalConfig;
}
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/errors.js
function _getMessage() {
	const internals = this._zod;
	internals.message ?? (internals.message = JSON.stringify(internals.def, jsonStringifyReplacer, 2));
	return internals.message;
}
function _setMessage(value) {
	this._zod.message = value;
}
const _messageDesc = {
	get: _getMessage,
	set: _setMessage,
	enumerable: true,
	configurable: true
};
const _issuesDesc = {
	value: void 0,
	enumerable: false
};
const _installedToString = new WeakSet([Object.prototype, Error.prototype]);
const initializer = (inst, def) => {
	inst.name = "$ZodError";
	_issuesDesc.value = def;
	Object.defineProperty(inst, "issues", _issuesDesc);
	_issuesDesc.value = void 0;
	Object.defineProperty(inst, "message", _messageDesc);
	const proto = Object.getPrototypeOf(inst);
	if (!_installedToString.has(proto)) {
		_installedToString.add(proto);
		Object.defineProperty(proto, "toString", {
			configurable: true,
			enumerable: false,
			get() {
				const value = () => this.message;
				Object.defineProperty(this, "toString", {
					value,
					configurable: true,
					writable: true
				});
				return value;
			},
			set(value) {
				Object.defineProperty(this, "toString", {
					value,
					configurable: true,
					writable: true
				});
			}
		});
	}
};
const $ZodRealError = $constructor("$ZodError", initializer, void 0, { Parent: Error });
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/parse.js
const _parse = (_Err) => {
	const fn = (schema, value, _ctx, _params) => {
		const ctx = _ctx ? {
			..._ctx,
			async: false
		} : { async: false };
		const result = schema._zod.run({
			value,
			issues: []
		}, ctx);
		if (result instanceof Promise) throw new $ZodAsyncError();
		if (result.issues.length) {
			const e = new ((_params?.Err) ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
			captureStackTrace(e, _params?.callee ?? fn);
			throw e;
		}
		return result.value;
	};
	return fn;
};
const parse = _parse($ZodRealError);
const _parseAsync = (_Err) => {
	const fn = async (schema, value, _ctx, params) => {
		const ctx = _ctx ? {
			..._ctx,
			async: true
		} : { async: true };
		let result = schema._zod.run({
			value,
			issues: []
		}, ctx);
		if (result instanceof Promise) result = await result;
		if (result.issues.length) {
			const e = new ((params?.Err) ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
			captureStackTrace(e, params?.callee ?? fn);
			throw e;
		}
		return result.value;
	};
	return fn;
};
const parseAsync = _parseAsync($ZodRealError);
const _safeParse = (_Err) => (schema, value, _ctx) => {
	const ctx = _ctx ? {
		..._ctx,
		async: false
	} : { async: false };
	const result = schema._zod.run({
		value,
		issues: []
	}, ctx);
	if (result instanceof Promise) throw new $ZodAsyncError();
	return result.issues.length ? failure(_Err, result.issues, ctx) : {
		success: true,
		data: result.value
	};
};
const safeParse = _safeParse($ZodRealError);
function failure(Err, issues, ctx) {
	let error;
	return {
		success: false,
		get error() {
			if (!error) {
				error = new Err(issues.map((iss) => finalizeIssue(iss, ctx, config())));
				issues = void 0;
				ctx = void 0;
			}
			return error;
		},
		set error(e) {
			error = e;
			issues = void 0;
			ctx = void 0;
		}
	};
}
const _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
	const ctx = _ctx ? {
		..._ctx,
		async: true
	} : { async: true };
	let result = schema._zod.run({
		value,
		issues: []
	}, ctx);
	if (result instanceof Promise) result = await result;
	return result.issues.length ? failure(_Err, result.issues, ctx) : {
		success: true,
		data: result.value
	};
};
const safeParseAsync = _safeParseAsync($ZodRealError);
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/regexes.js
const anyString = /^[\s\S]{0,}$/;
const number$1 = /^-?\d+(?:\.\d+)?$/;
const boolean$1 = /^(?:true|false)$/i;
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/checks.js
const $ZodCheck = $constructor("$ZodCheck", (inst, def) => {
	var _a;
	inst._zod ?? (inst._zod = {});
	inst._zod.def = def;
	(_a = inst._zod).onattach ?? (_a.onattach = []);
});
const numericOriginMap = {
	number: "number",
	bigint: "bigint",
	object: "date"
};
const $ZodCheckGreaterThan = $constructor("$ZodCheckGreaterThan", (inst, def) => {
	$ZodCheck.init(inst, def);
	const origin = numericOriginMap[typeof def.value];
	inst._zod.check = (payload) => {
		if (def.inclusive ? payload.value >= def.value : payload.value > def.value) return;
		payload.issues.push({
			origin: numericOriginMap[typeof payload.value] ?? origin,
			code: "too_small",
			minimum: typeof def.value === "object" ? def.value.getTime() : def.value,
			input: payload.value,
			inclusive: def.inclusive,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckNumberFormat = $constructor("$ZodCheckNumberFormat", (inst, def) => {
	$ZodCheck.init(inst, def);
	def.format = def.format || "float64";
	const isInt = def.format?.includes("int");
	const origin = isInt ? "int" : "number";
	const [minimum, maximum] = NUMBER_FORMAT_RANGES[def.format];
	inst._zod.check = (payload) => {
		const input = payload.value;
		if (isInt) {
			if (!Number.isInteger(input)) {
				payload.issues.push({
					expected: origin,
					format: def.format,
					code: "invalid_type",
					continue: false,
					input,
					inst
				});
				return;
			}
			if (!Number.isSafeInteger(input)) {
				if (input > 0) payload.issues.push({
					input,
					code: "too_big",
					maximum: Number.MAX_SAFE_INTEGER,
					note: "Integers must be within the safe integer range.",
					inst,
					origin,
					inclusive: true,
					continue: !def.abort
				});
				else payload.issues.push({
					input,
					code: "too_small",
					minimum: Number.MIN_SAFE_INTEGER,
					note: "Integers must be within the safe integer range.",
					inst,
					origin,
					inclusive: true,
					continue: !def.abort
				});
				return;
			}
		}
		if (input < minimum) payload.issues.push({
			origin: "number",
			input,
			code: "too_small",
			minimum,
			inclusive: true,
			inst,
			continue: !def.abort
		});
		if (input > maximum) payload.issues.push({
			origin: "number",
			input,
			code: "too_big",
			maximum,
			inclusive: true,
			inst,
			continue: !def.abort
		});
	};
});
const $ZodCheckStartsWith = $constructor("$ZodCheckStartsWith", (inst, def) => {
	$ZodCheck.init(inst, def);
	const pattern = new RegExp(`^${escapeRegex(def.prefix)}.*`);
	def.pattern ?? (def.pattern = pattern);
	inst._zod.check = (payload) => {
		if (payload.value.startsWith(def.prefix)) return;
		payload.issues.push({
			origin: "string",
			code: "invalid_format",
			format: "starts_with",
			prefix: def.prefix,
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/versions.js
const version = {
	major: 4,
	minor: 6,
	patch: 7
};
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/schemas.js
const $ZodType = $constructor("$ZodType", (inst, def) => {
	var _a;
	inst ?? (inst = {});
	inst._zod.def = def;
	inst._zod.bag = inst._zod.bag || {};
	inst._zod.version = version;
	const defChecks = inst._zod.def.checks;
	const checks = inst._zod.traits.has("$ZodCheck") ? [inst, ...defChecks ?? []] : defChecks?.length ? [...defChecks] : [];
	for (const ch of checks) for (const fn of ch._zod.onattach) fn(inst);
	if (checks.length === 0) {
		(_a = inst._zod).deferred ?? (_a.deferred = []);
		inst._zod.deferred?.push(() => {
			inst._zod.run = inst._zod.parse;
		});
	} else {
		const runChecks = (payload, checks, ctx) => {
			if (payload.memo) return payload;
			let isAborted = aborted(payload);
			let asyncResult;
			for (const ch of checks) {
				if (ch._zod.def.when) {
					if (explicitlyAborted(payload)) continue;
					if (!ch._zod.def.when(payload)) continue;
				} else if (isAborted) continue;
				const currLen = payload.issues.length;
				const _ = ch._zod.check(payload);
				if (_ instanceof Promise && ctx?.async === false) throw new $ZodAsyncError();
				if (asyncResult || _ instanceof Promise) asyncResult = (asyncResult ?? Promise.resolve()).then(async () => {
					await _;
					if (payload.issues.length === currLen) return;
					attachSchema(payload.issues, currLen, inst);
					if (!isAborted) isAborted = aborted(payload, currLen);
				});
				else {
					if (payload.issues.length === currLen) continue;
					attachSchema(payload.issues, currLen, inst);
					if (!isAborted) isAborted = aborted(payload, currLen);
				}
			}
			if (asyncResult) return asyncResult.then(() => {
				return payload;
			});
			return payload;
		};
		const handleCanaryResult = (canary, payload, ctx) => {
			if (aborted(canary)) {
				canary.aborted = true;
				return canary;
			}
			const checkResult = runChecks(payload, checks, ctx);
			if (checkResult instanceof Promise) {
				if (ctx.async === false) throw new $ZodAsyncError();
				return checkResult.then((checkResult) => inst._zod.parse(checkResult, ctx));
			}
			return inst._zod.parse(checkResult, ctx);
		};
		inst._zod.run = (payload, ctx) => {
			if (ctx.skipChecks) return inst._zod.parse(payload, ctx);
			if (ctx.direction === "backward") {
				const canary = inst._zod.parse({
					value: payload.value,
					issues: []
				}, {
					...ctx,
					skipChecks: true
				});
				if (canary instanceof Promise) return canary.then((canary) => {
					return handleCanaryResult(canary, payload, ctx);
				});
				return handleCanaryResult(canary, payload, ctx);
			}
			const result = inst._zod.parse(payload, ctx);
			if (result instanceof Promise) {
				if (ctx.async === false) throw new $ZodAsyncError();
				return result.then((result) => runChecks(result, checks, ctx));
			}
			return runChecks(result, checks, ctx);
		};
	}
}, {
	get "~standard"() {
		return hide(this, "~standard", standardProps(this));
	},
	set "~standard"(value) {
		own(this, "~standard", value);
	}
});
const toStandardResult = (r, ctx) => r.issues.length ? { issues: r.issues.map((iss) => finalizeIssue(iss, ctx, config())) } : { value: r.value };
async function validateAsync(inst, value) {
	const ctx = { async: true };
	return toStandardResult(await inst._zod.run({
		value,
		issues: []
	}, ctx), ctx);
}
function standardProps(inst) {
	return {
		validate: (value) => {
			const ctx = { async: false };
			try {
				const r = inst._zod.run({
					value,
					issues: []
				}, ctx);
				if (!(r instanceof Promise)) return toStandardResult(r, ctx);
			} catch (_) {}
			return validateAsync(inst, value);
		},
		vendor: "zod",
		version: 1
	};
}
const $ZodString = $constructor("$ZodString", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.pattern = def.pattern ?? anyString;
	inst._zod.parse = (payload, _) => {
		if (def.coerce) try {
			payload.value = String(payload.value);
		} catch (_) {}
		if (typeof payload.value === "string") return payload;
		payload.issues.push({
			expected: "string",
			code: "invalid_type",
			input: payload.value,
			inst
		});
		return payload;
	};
});
const $ZodNumber = $constructor("$ZodNumber", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.pattern = number$1;
	inst._zod.parse = (payload, _ctx) => {
		if (def.coerce) try {
			payload.value = Number(payload.value);
		} catch (_) {}
		const input = payload.value;
		if (typeof input === "number" && !Number.isNaN(input) && Number.isFinite(input)) return payload;
		const received = typeof input === "number" ? Number.isNaN(input) ? "NaN" : !Number.isFinite(input) ? String(input) : void 0 : void 0;
		payload.issues.push({
			expected: "number",
			code: "invalid_type",
			input,
			inst,
			...received ? { received } : {}
		});
		return payload;
	};
});
const $ZodNumberFormat = $constructor("$ZodNumberFormat", (inst, def) => {
	$ZodCheckNumberFormat.init(inst, def);
	$ZodNumber.init(inst, def);
});
const $ZodBoolean = $constructor("$ZodBoolean", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.pattern = boolean$1;
	inst._zod.parse = (payload, _ctx) => {
		if (def.coerce) try {
			payload.value = Boolean(payload.value);
		} catch (_) {}
		const input = payload.value;
		if (typeof input === "boolean") return payload;
		payload.issues.push({
			expected: "boolean",
			code: "invalid_type",
			input,
			inst
		});
		return payload;
	};
});
function capSize(inst, size) {
	const caps = sizeCaps(inst._zod.def.checks);
	if (!caps.length) return;
	const cap = Math.min(...caps.map((c) => c[0]));
	const parse = inst._zod.parse;
	inst._zod.parse = (payload, ctx) => {
		const n = size(payload.value);
		if (n > cap && !ctx?.skipChecks && ctx?.direction !== "backward") {
			for (const [max, ch] of sizeCaps(inst._zod.def.checks)) if (n > max && ch._zod.def.when(payload)) {
				const start = payload.issues.length;
				ch._zod.check(payload);
				payload.issues[start].continue = false;
				attachSchema(payload.issues, start, inst);
				return payload;
			}
		}
		return parse(payload, ctx);
	};
}
const arraySize = (input) => Array.isArray(input) ? input.length : -1;
function handleArrayResult(result, final, index) {
	if (result.issues.length) final.issues.push(...prefixIssues(index, result.issues));
	final.value[index] = result.value;
}
const $ZodArray = $constructor("$ZodArray", (inst, def) => {
	$ZodType.init(inst, def);
	const memo = globalConfig.memoizer;
	memo?.attach(inst);
	inst._zod.parse = (payload, ctx) => {
		const input = payload.value;
		if (!Array.isArray(input)) {
			payload.issues.push({
				expected: "array",
				code: "invalid_type",
				input,
				inst
			});
			return payload;
		}
		payload.value = memo ? memo.alloc(inst, payload, Array(input.length), ctx) : Array(input.length);
		const proms = [];
		const abortEarly = ctx?.abortEarly;
		for (let i = 0; i < input.length; i++) {
			const item = input[i];
			const result = def.element._zod.run({
				value: item,
				issues: []
			}, ctx);
			if (result instanceof Promise) proms.push(result.then((result) => handleArrayResult(result, payload, i)));
			else {
				handleArrayResult(result, payload, i);
				if (abortEarly && result.issues.length !== 0 && aborted(result)) break;
			}
		}
		if (proms.length) return Promise.all(proms).then(() => payload);
		return payload;
	};
	capSize(inst, arraySize);
});
function handlePropertyResult(result, final, key, input, optin, optout) {
	const isPresent = key in input;
	const isOptionalOut = optout === "optional";
	if (!isPresent && isOptionalOut && optin === "optional") return;
	if (result.issues.length) {
		if (optin !== void 0 && isOptionalOut && !isPresent) return;
		final.issues.push(...prefixIssues(key, result.issues));
	}
	if (!isPresent && optin === void 0) {
		if (!result.issues.length) final.issues.push({
			code: "invalid_type",
			expected: "nonoptional",
			input: void 0,
			path: [key]
		});
		return;
	}
	if (result.value === void 0) {
		if (isPresent || optin === "defaulted" && !isOptionalOut) final.value[key] = void 0;
	} else final.value[key] = result.value;
}
const NO_SYMBOL_KEYS = [];
function normalizeDef(def) {
	const keys = Object.keys(def.shape);
	const ownSymbols = Object.getOwnPropertySymbols(def.shape);
	const symbolKeys = ownSymbols.length ? ownSymbols : NO_SYMBOL_KEYS;
	const allKeys = symbolKeys.length ? [...keys, ...symbolKeys] : keys;
	for (const k of allKeys) if (!def.shape?.[k]?._zod?.traits?.has("$ZodType")) throw new Error(`Invalid element at key "${String(k)}": expected a Zod schema`);
	const okeys = optionalKeys(def.shape);
	return {
		...def,
		allKeys,
		symbolKeys,
		keySet: new Set(keys),
		numKeys: keys.length,
		optionalKeys: new Set(okeys)
	};
}
function handleCatchall(proms, input, payload, ctx, def, inst, abortEarly) {
	const unrecognized = [];
	const keySet = def.keySet;
	const _catchall = def.catchall._zod;
	const t = _catchall.def.type;
	const optin = _catchall.optin;
	const optout = _catchall.optout;
	let seen = 0;
	for (const key in input) {
		if (abortEarly && payload.issues.length !== seen) {
			if (aborted(payload, seen)) break;
			seen = payload.issues.length;
		}
		if (keySet.has(key)) continue;
		if (key === "__proto__") {
			if (t === "never") unrecognized.push(key);
			continue;
		}
		if (t === "never") {
			unrecognized.push(key);
			continue;
		}
		const r = _catchall.run({
			value: input[key],
			issues: []
		}, ctx);
		if (r instanceof Promise) proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
		else handlePropertyResult(r, payload, key, input, optin, optout);
	}
	if (unrecognized.length) payload.issues.push({
		code: "unrecognized_keys",
		keys: unrecognized,
		input,
		inst,
		continue: true
	});
	if (!proms.length) return payload;
	return Promise.all(proms).then(() => {
		return payload;
	});
}
const $ZodObject = $constructor("$ZodObject", (inst, def) => {
	$ZodType.init(inst, def);
	const desc = Object.getOwnPropertyDescriptor(def, "shape");
	const sh = desc?.get ? desc.get.raw : def.shape ?? {};
	if (sh) {
		const get = () => {
			const newSh = { ...sh };
			Object.defineProperty(def, "shape", { value: newSh });
			get.raw = newSh;
			return newSh;
		};
		get.raw = sh;
		Object.defineProperty(def, "shape", { get });
	}
	const _normalized = cached(() => normalizeDef(def));
	defineLazyInternal(inst, "propValues", (zod) => {
		const shape = zod.def.shape;
		const propValues = {};
		for (const key in shape) {
			const field = shape[key]._zod;
			if (field.values) {
				if (!Object.prototype.hasOwnProperty.call(propValues, key)) assignProp(propValues, key, new Set());
				for (const v of field.values) propValues[key].add(v);
				if (field.optin !== void 0) propValues[key].add(void 0);
			}
		}
		return propValues;
	});
	const isObject$1 = isObject;
	const catchall = def.catchall;
	let value;
	const memo = globalConfig.memoizer;
	memo?.attach(inst);
	inst._zod.parse = (payload, ctx) => {
		value ?? (value = _normalized.value);
		const input = payload.value;
		if (!isObject$1(input)) {
			payload.issues.push({
				expected: "object",
				code: "invalid_type",
				input,
				inst
			});
			return payload;
		}
		payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
		const proms = [];
		const shape = value.shape;
		const abortEarly = ctx?.abortEarly;
		let seen = payload.issues.length;
		for (const key of value.allKeys) {
			if (abortEarly && payload.issues.length !== seen) {
				if (aborted(payload, seen)) break;
				seen = payload.issues.length;
			}
			if (key === "__proto__") continue;
			const el = shape[key];
			const optin = el._zod.optin;
			const optout = el._zod.optout;
			const r = el._zod.run({
				value: input[key],
				issues: []
			}, ctx);
			if (r instanceof Promise) proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
			else handlePropertyResult(r, payload, key, input, optin, optout);
		}
		if (!catchall) return proms.length ? Promise.all(proms).then(() => payload) : payload;
		return handleCatchall(proms, input, payload, ctx, _normalized.value, inst, abortEarly === true);
	};
});
function handleUnionResults(results, final, inst, ctx) {
	for (const result of results) if (result.issues.length === 0) {
		final.value = result.value;
		return final;
	}
	const nonaborted = results.filter((r) => !aborted(r));
	if (nonaborted.length === 1) {
		final.value = nonaborted[0].value;
		return nonaborted[0];
	}
	final.issues.push({
		code: "invalid_union",
		input: final.value,
		inst,
		errors: results.map((result) => result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
	});
	return final;
}
const $ZodUnion = $constructor("$ZodUnion", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "optin", (zod) => zod.def.options.some((o) => o._zod.optin === "defaulted") ? "defaulted" : zod.def.options.some((o) => o._zod.optin !== void 0) ? "optional" : void 0);
	defineLazyInternal(inst, "optout", (zod) => zod.def.options.some((o) => o._zod.optout === "optional") ? "optional" : void 0);
	defineLazyInternal(inst, "values", (zod) => {
		if (zod.def.options.every((o) => o._zod.values)) return new Set(zod.def.options.flatMap((option) => Array.from(option._zod.values)));
	});
	defineLazyInternal(inst, "pattern", (zod) => {
		if (zod.def.options.every((o) => o._zod.pattern)) {
			const patterns = zod.def.options.map((o) => o._zod.pattern);
			return new RegExp(`^(${patterns.map((p) => cleanRegex(p.source)).join("|")})$`);
		}
	});
	const first = def.options.length === 1 ? def.options[0]._zod.run : null;
	inst._zod.parse = (payload, ctx) => {
		if (first) return first(payload, ctx);
		let async = false;
		const results = [];
		for (const option of def.options) {
			const result = option._zod.run({
				value: payload.value,
				issues: []
			}, ctx);
			if (result instanceof Promise) {
				results.push(result);
				async = true;
			} else {
				if (result.issues.length === 0) return result;
				results.push(result);
			}
		}
		if (!async) return handleUnionResults(results, payload, inst, ctx);
		return Promise.all(results).then((results) => {
			return handleUnionResults(results, payload, inst, ctx);
		});
	};
});
function handleOptionalResult(payload, result) {
	payload.value = result.issues.length ? void 0 : result.value;
	return payload;
}
const $ZodOptional = $constructor("$ZodOptional", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
	inst._zod.optout = "optional";
	defineLazyInternal(inst, "values", (zod) => {
		const values = zod.def.innerType._zod.values;
		return values ? new Set([...values, void 0]) : void 0;
	});
	defineLazyInternal(inst, "pattern", (zod) => {
		const pattern = zod.def.innerType._zod.pattern;
		return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : void 0;
	});
	inst._zod.parse = (payload, ctx) => {
		if (payload.value === void 0) {
			if (def.innerType._zod.optin !== "defaulted") return payload;
			const result = def.innerType._zod.run({
				value: payload.value,
				issues: []
			}, ctx);
			if (result instanceof Promise) return result.then((result) => handleOptionalResult(payload, result));
			return handleOptionalResult(payload, result);
		}
		return def.innerType._zod.run(payload, ctx);
	};
});
const $ZodNullable = $constructor("$ZodNullable", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin);
	defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
	defineLazyInternal(inst, "pattern", (zod) => {
		const pattern = zod.def.innerType._zod.pattern;
		return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : void 0;
	});
	defineLazyInternal(inst, "values", (zod) => {
		return zod.def.innerType._zod.values ? new Set([...zod.def.innerType._zod.values, null]) : void 0;
	});
	inst._zod.parse = (payload, ctx) => {
		if (payload.value === null) return payload;
		return def.innerType._zod.run(payload, ctx);
	};
});
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/api.js
function snapshotChecks(def) {
	if (def.checks) def.checks = [...def.checks];
	return def;
}
function _string(Class, params) {
	return new Class(snapshotChecks({
		type: "string",
		...normalizeParams(params)
	}));
}
function _number(Class, params) {
	return new Class(snapshotChecks({
		type: "number",
		checks: [],
		...normalizeParams(params)
	}));
}
function _int(Class, params) {
	return new Class({
		type: "number",
		check: "number_format",
		abort: false,
		format: "safeint",
		...normalizeParams(params)
	});
}
function _boolean(Class, params) {
	return new Class({
		type: "boolean",
		...normalizeParams(params)
	});
}
function _gte(value, params) {
	return new $ZodCheckGreaterThan({
		check: "greater_than",
		...normalizeParams(params),
		value,
		inclusive: true
	});
}
function _nonnegative(params) {
	return _gte(0, params);
}
function _startsWith(prefix, params) {
	return new $ZodCheckStartsWith({
		check: "string_format",
		format: "starts_with",
		...normalizeParams(params),
		prefix
	});
}
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/mini/schemas.js
const ZodMiniType = $constructor("ZodMiniType", (inst, def) => {
	if (!inst._zod) throw new Error("Uninitialized schema in ZodMiniType.");
	$ZodType.init(inst, def);
	inst.def = def;
	inst.type = def.type;
}, {
	get with() {
		return this.check;
	},
	set with(value) {
		own(this, "with", value);
	},
	parse(data, params) {
		return parse(this, data, params, { callee: this.parse });
	},
	parseAsync(data, params) {
		return parseAsync(this, data, params, { callee: this.parseAsync });
	},
	safeParse(data, params) {
		return safeParse(this, data, params);
	},
	safeParseAsync(data, params) {
		return safeParseAsync(this, data, params);
	},
	check(...checks) {
		const def = this.def;
		return this.clone({
			...def,
			checks: [...def.checks ?? [], ...checks.map((ch) => typeof ch === "function" ? { _zod: {
				check: ch,
				def: { check: "custom" },
				onattach: []
			} } : ch)]
		}, { parent: true });
	},
	clone(_def, params) {
		return clone(this, _def, params);
	},
	brand() {
		return this;
	},
	register(reg, meta) {
		reg.add(this, meta);
		return this;
	},
	apply(fn, ...args) {
		return args.length === 0 ? fn(this) : fn(this, ...args);
	}
});
const ZodMiniString = $constructor("ZodMiniString", (inst, def) => {
	$ZodString.init(inst, def);
	ZodMiniType.init(inst, def);
});
function string(params) {
	return _string(ZodMiniString, params);
}
const ZodMiniNumber = $constructor("ZodMiniNumber", (inst, def) => {
	$ZodNumber.init(inst, def);
	ZodMiniType.init(inst, def);
});
function number(params) {
	return _number(ZodMiniNumber, params);
}
const ZodMiniNumberFormat = $constructor("ZodMiniNumberFormat", (inst, def) => {
	$ZodNumberFormat.init(inst, def);
	ZodMiniNumber.init(inst, def);
});
function int(params) {
	return _int(ZodMiniNumberFormat, params);
}
const ZodMiniBoolean = $constructor("ZodMiniBoolean", (inst, def) => {
	$ZodBoolean.init(inst, def);
	ZodMiniType.init(inst, def);
});
function boolean(params) {
	return _boolean(ZodMiniBoolean, params);
}
const ZodMiniArray = $constructor("ZodMiniArray", (inst, def) => {
	$ZodArray.init(inst, def);
	ZodMiniType.init(inst, def);
});
function array(element, params) {
	return new ZodMiniArray({
		type: "array",
		element,
		...normalizeParams(params)
	});
}
const ZodMiniObject = $constructor("ZodMiniObject", (inst, def) => {
	$ZodObject.init(inst, def);
	ZodMiniType.init(inst, def);
	installLazyProp(inst, "shape", (self) => self._zod.def.shape, false);
});
function object(shape, params) {
	const def = {
		type: "object",
		shape: shape ?? {},
		...normalizeParams(params)
	};
	return new ZodMiniObject(def);
}
const ZodMiniUnion = $constructor("ZodMiniUnion", (inst, def) => {
	$ZodUnion.init(inst, def);
	ZodMiniType.init(inst, def);
});
function union(options, params) {
	return new ZodMiniUnion({
		type: "union",
		options,
		...normalizeParams(params)
	});
}
const ZodMiniOptional = $constructor("ZodMiniOptional", (inst, def) => {
	$ZodOptional.init(inst, def);
	ZodMiniType.init(inst, def);
});
function optional(innerType) {
	return new ZodMiniOptional({
		type: "optional",
		innerType
	});
}
const ZodMiniNullable = $constructor("ZodMiniNullable", (inst, def) => {
	$ZodNullable.init(inst, def);
	ZodMiniType.init(inst, def);
});
function nullable(innerType) {
	return new ZodMiniNullable({
		type: "nullable",
		innerType
	});
}
// src/icecast.ts
const ICECAST_STATUS_PATH = "/status-json.xsl";
const MAX_STATUS_BYTES = 262144;
const scalar = optional(nullable(union([
	string(),
	number(),
	boolean()
])));
const IcecastSourceSchema = object({
	listenurl: string(),
	listeners: optional(int().check(_nonnegative())),
	stream_start_iso8601: optional(nullable(string())),
	server_type: optional(nullable(string())),
	subtype: scalar,
	bitrate: scalar,
	audio_bitrate: scalar,
	artist: scalar,
	title: scalar
});
const IcecastStatusSchema = object({ icestats: object({ source: optional(nullable(union([IcecastSourceSchema, array(IcecastSourceSchema)]))) }) });
function parseIcecastStatus(text) {
	let json;
	try {
		json = JSON.parse(text);
	} catch {
		return null;
	}
	const parsed = IcecastStatusSchema.safeParse(json);
	if (!parsed.success) return null;
	const { source } = parsed.data.icestats;
	if (!source) return [];
	return Array.isArray(source) ? source : [source];
}
async function readCapped(body, maxBytes) {
	if (!body) return "";
	const reader = body.getReader();
	const chunks = [];
	let total = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value) continue;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString("utf8");
}
async function readStatus(url, deps, signal) {
	const get = () => deps.fetch(url, {
		method: "GET",
		headers: {},
		redirect: "manual",
		signal
	});
	let answer;
	try {
		answer = await get();
	} catch {
		if (signal.aborted) return { status: "stopped" };
		await deps.sleep(250, signal);
		if (signal.aborted) return { status: "stopped" };
		try {
			answer = await get();
		} catch {
			return { status: "stopped" };
		}
	}
	if (answer.status !== 200) {
		await answer.body?.cancel().catch(() => {});
		return {
			status: "unknown",
			problem: `answered ${answer.status}`,
			answer: answer.status
		};
	}
	let text;
	try {
		text = await readCapped(answer.body, MAX_STATUS_BYTES);
	} catch {
		if (signal.aborted) return { status: "stopped" };
		return {
			status: "unknown",
			problem: "broke off before its end"
		};
	}
	if (text === null) return {
		status: "unknown",
		problem: "is larger than 256 KiB"
	};
	return {
		status: "read",
		text
	};
}
async function readIcecast(icecastUrl, deps, signal) {
	const read = await readStatus(`${icecastUrl}${ICECAST_STATUS_PATH}`, deps, signal);
	if (read.status === "stopped") return read;
	if (read.status === "unknown") return {
		status: "unknown",
		problem: read.problem
	};
	const sources = parseIcecastStatus(read.text);
	if (!sources) return {
		status: "unknown",
		problem: "isn't Icecast's status JSON"
	};
	return {
		status: sources.some((source) => typeof source.stream_start_iso8601 === "string") ? "on_air" : "dead_air",
		sources
	};
}
// src/azuracast.ts
const AZURACAST_NOW_PLAYING_PATH = "/api/nowplaying";
const ICECAST_CHECK_MS = 5e3;
const ListenersSchema = object({ total: int().check(_nonnegative()) });
const AzuraCastMountSchema = object({
	path: string().check(_startsWith("/")),
	url: optional(nullable(string())),
	bitrate: optional(nullable(int())),
	format: optional(nullable(string())),
	listeners: ListenersSchema
});
const AzuraCastNowPlayingSchema = object({
	station: object({
		id: int(),
		shortcode: string(),
		frontend: string(),
		mounts: array(AzuraCastMountSchema)
	}),
	listeners: ListenersSchema,
	now_playing: optional(nullable(object({ song: object({ text: string() }) }))),
	is_online: boolean()
});
const IcecastKhSourceSchema = object({
	listenurl: optional(nullable(string())),
	server_type: optional(nullable(string()))
});
const IcecastKhStatusSchema = object({ icestats: object({ source: optional(nullable(union([array(IcecastKhSourceSchema), IcecastKhSourceSchema]))) }) });
const REDIRECTED = ": AzuraCast redirects the agent's plain-HTTP read to HTTPS. Turn off \"Always Use HTTPS\" in AzuraCast's System Settings (Security & Privacy) for the agent to read the station";
const NOT_SERVING = "answers, but the station's Icecast doesn't: listeners probably can't connect";
function parseAzuraCastStations(text) {
	let json;
	try {
		json = JSON.parse(text);
	} catch {
		return null;
	}
	const parsed = array(AzuraCastNowPlayingSchema).safeParse(json);
	return parsed.success ? parsed.data : null;
}
function decoded(path) {
	try {
		return decodeURIComponent(path);
	} catch {
		return path;
	}
}
function listenPath(shortcode) {
	if ([
		"",
		".",
		".."
	].includes(shortcode) || /\p{Surrogate}/u.test(shortcode)) return void 0;
	return `/listen/${encodeURIComponent(shortcode)}`;
}
function servedMounts(text, station) {
	let json;
	try {
		json = JSON.parse(text);
	} catch {
		return null;
	}
	const parsed = IcecastKhStatusSchema.safeParse(json);
	if (!parsed.success) return null;
	const { source } = parsed.data.icestats;
	const urls = (Array.isArray(source) ? source : source ? [source] : []).flatMap((s) => s.server_type && s.listenurl && URL.canParse(s.listenurl) ? [new URL(s.listenurl)] : []);
	const live = new Set(urls.flatMap((url) => [url.href, decoded(url.pathname)]));
	return station.mounts.filter(({ path, url }) => live.has(decoded(path)) || live.has(decoded(`/listen/${station.shortcode}${path}`)) || url && URL.canParse(url) && live.has(new URL(url).href)).map((mount) => mount.path);
}
async function checkIcecast(azuracastUrl, station, deps, signal) {
	const listen = listenPath(station.shortcode);
	if (listen === void 0) return {
		status: "unknown",
		problem: "names the station with no usable short name"
	};
	const read = await readStatus(`${azuracastUrl}${listen}${ICECAST_STATUS_PATH}`, deps, AbortSignal.any([signal, AbortSignal.timeout(ICECAST_CHECK_MS)]));
	if (read.status === "stopped") return read;
	const page = "answers, but the station's Icecast status page";
	if (read.status === "unknown") {
		if (read.answer === 502 || read.answer === 504) return { status: "stopped" };
		if (read.answer === 403) return { status: "serving" };
		return {
			status: "unknown",
			problem: `${page} ${read.problem}`
		};
	}
	const served = servedMounts(read.text, station);
	if (!served) return {
		status: "unknown",
		problem: `${page} isn't Icecast's status JSON`
	};
	return {
		status: "serving",
		served
	};
}
async function readAzuraCast(azuracastUrl, deps, signal) {
	const read = await readStatus(`${azuracastUrl}${AZURACAST_NOW_PLAYING_PATH}`, deps, signal);
	if (read.status === "stopped") return read;
	if (read.status === "unknown") {
		const redirected = read.answer !== void 0 && read.answer >= 300 && read.answer < 400;
		return {
			status: "unknown",
			problem: `${read.problem}${redirected ? REDIRECTED : ""}`
		};
	}
	const stations = parseAzuraCastStations(read.text);
	if (!stations) return {
		status: "unknown",
		problem: "isn't AzuraCast's now-playing JSON"
	};
	const [first] = stations.toSorted((a, b) => a.station.id - b.station.id);
	if (!first) return {
		status: "unknown",
		problem: "lists no station: AzuraCast has no station yet, or none with its public page on"
	};
	const online = first.is_online;
	if (first.station.frontend !== "icecast") return {
		status: online ? "on_air" : "dead_air",
		azuracast: first
	};
	const icecast = await checkIcecast(azuracastUrl, first.station, deps, signal);
	if (signal.aborted) return { status: "stopped" };
	if (icecast.status === "stopped") return {
		status: "stopped",
		problem: NOT_SERVING
	};
	if (icecast.status === "unknown") return online ? icecast : {
		status: "dead_air",
		azuracast: first
	};
	const { served } = icecast;
	const heard = !served || served.length > 0 || first.station.mounts.length === 0;
	return {
		status: online && heard ? "on_air" : "dead_air",
		azuracast: first,
		...served && { served }
	};
}
const MAX_MOUNTS = 32;
const MAX_LISTENERS = 5e5;
const MAX_NOW_PLAYING = 240;
const PATH = /^(?:\/|(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)+)$/;
const MAX_PATH = 120;
const PUBLIC_PATH = /^(?:\/(?!\.{1,2}(?:\/|$))(?:[A-Za-z0-9._~()-]|%[0-9A-F]{2})+)+$/;
const MAX_PUBLIC_PATH = 480;
const CODEC = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,31}$/;
const MIN_BITRATE = 8;
const MAX_BITRATE = 1536;
function numberOf(value) {
	if (typeof value === "number") return value;
	if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) return Number(value);
}
function textOf(value) {
	return value === null || value === void 0 ? "" : String(value).trim();
}
function pathOf(listenurl) {
	if (!URL.canParse(listenurl) || !/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*\//.test(listenurl)) return;
	return new URL(listenurl).pathname;
}
function codecOf(source) {
	const type = source.server_type?.split(";")[0]?.trim().toLowerCase();
	if (!type?.includes("/")) return void 0;
	if (type === "audio/mpeg") return "mp3";
	if (type === "audio/aacp") return "aac+";
	if (type === "application/ogg" || type === "audio/ogg") return textOf(source.subtype).split("/")[0]?.trim().toLowerCase() || "ogg";
	return type.slice(type.indexOf("/") + 1).replace(/^x-/, "");
}
function bitrateOf(source) {
	const kbps = numberOf(source.bitrate);
	if (kbps !== void 0) return Math.round(kbps);
	const bps = numberOf(source.audio_bitrate);
	return bps === void 0 ? void 0 : Math.round(bps / 1e3);
}
function checkedMount({ path, publicPath, codec, bitrateKbps, listeners, sourceConnected }, redact) {
	if (path === void 0 || path.length > MAX_PATH || !PATH.test(path)) return void 0;
	if (codec === void 0 || !CODEC.test(codec)) return void 0;
	if (bitrateKbps === void 0 || bitrateKbps < MIN_BITRATE || bitrateKbps > MAX_BITRATE) return;
	if (redact(path) !== path || redact(codec) !== codec) return void 0;
	return {
		path,
		...publicPath !== void 0 && publicPath.length <= MAX_PUBLIC_PATH && PUBLIC_PATH.test(publicPath) && redact(publicPath) === publicPath && { publicPath },
		codec,
		bitrateKbps,
		listeners: Math.min(listeners, MAX_LISTENERS),
		sourceConnected
	};
}
function mountOf(source, redact) {
	return checkedMount({
		path: pathOf(source.listenurl),
		codec: codecOf(source),
		bitrateKbps: bitrateOf(source),
		listeners: source.listeners ?? 0,
		sourceConnected: typeof source.stream_start_iso8601 === "string"
	}, redact);
}
function songOf(text, redact) {
	return redact(text).slice(0, MAX_NOW_PLAYING);
}
function nowPlayingOf(sources, redact) {
	for (const source of sources) {
		if (typeof source.stream_start_iso8601 !== "string") continue;
		const title = textOf(source.title);
		if (!title) continue;
		const artist = textOf(source.artist);
		return songOf(artist ? `${artist} - ${title}` : title, redact);
	}
}
function azuracastHeartbeat({ status, azuracast, served }, redact) {
	const mounts = [];
	const listen = listenPath(azuracast.station.shortcode);
	for (const mount of azuracast.station.mounts) {
		const checked = checkedMount({
			path: mount.path,
			...listen !== void 0 && { publicPath: `${listen}${mount.path}` },
			codec: mount.format?.trim().toLowerCase() || void 0,
			bitrateKbps: mount.bitrate ?? void 0,
			listeners: mount.listeners.total,
			sourceConnected: azuracast.is_online && (served?.includes(mount.path) ?? true)
		}, redact);
		if (checked && mounts.length < MAX_MOUNTS) mounts.push(checked);
	}
	const heartbeat = {
		v: 1,
		type: "heartbeat",
		status,
		listenersOnline: Math.min(azuracast.listeners.total, MAX_LISTENERS),
		mounts
	};
	const song = status === "on_air" ? azuracast.now_playing?.song.text.trim() ?? "" : "";
	if (song) heartbeat.nowPlaying = songOf(song, redact);
	return heartbeat;
}
function heartbeatOf(reading, redact) {
	if ("azuracast" in reading) return azuracastHeartbeat(reading, redact);
	const sources = "sources" in reading ? reading.sources : [];
	const listeners = sources.reduce((sum, source) => sum + (source.listeners ?? 0), 0);
	const mounts = [];
	for (const source of sources) {
		const mount = mountOf(source, redact);
		if (mount && mounts.length < MAX_MOUNTS) mounts.push(mount);
	}
	const heartbeat = {
		v: 1,
		type: "heartbeat",
		status: reading.status,
		listenersOnline: Math.min(listeners, MAX_LISTENERS),
		mounts
	};
	const nowPlaying = nowPlayingOf(sources, redact);
	if (nowPlaying) heartbeat.nowPlaying = nowPlaying;
	return heartbeat;
}
// src/agent.ts
const HEARTBEAT_MS = 6e4;
const MAX_REFUSAL_BYTES = 4096;
const MAX_MESSAGE = 300;
const STACKS = {
	icecast: {
		name: "Icecast",
		page: "Icecast's status page",
		setting: "OPSCREW_RADIO_ICECAST_URL",
		url: "http://app:8000",
		read: readIcecast
	},
	azuracast: {
		name: "AzuraCast",
		page: "AzuraCast's now playing",
		setting: "OPSCREW_RADIO_AZURACAST_URL",
		url: "http://app",
		read: readAzuraCast
	}
};
function isLoopback(hostname) {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	return host === "127.0.0.1" || host === "::1";
}
function configFrom(env) {
	const need = (name) => {
		const value = env[name]?.trim();
		if (!value) throw new Error(`${name} is not set. Set it in the radio worker's settings and restart it.`);
		return value;
	};
	const url = need("OPSCREW_RADIOSRV_URL").replace(/\/+$/, "");
	const dashboard = URL.canParse(url) ? new URL(url) : null;
	if (!dashboard || !(dashboard.protocol === "https:" || dashboard.protocol === "http:" && isLoopback(dashboard.hostname))) throw new Error("OPSCREW_RADIOSRV_URL must be an https:// address of RadioSrv's agent routes.");
	const stationId = need("OPSCREW_RADIO_STATION_ID");
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stationId)) throw new Error("OPSCREW_RADIO_STATION_ID must be the station's id from RadioSrv.");
	const stack = env.OPSCREW_RADIO_STACK?.trim() || "icecast";
	if (stack !== "icecast" && stack !== "azuracast") throw new Error("OPSCREW_RADIO_STACK must be icecast or azuracast.");
	const { setting, url: fallback } = STACKS[stack];
	const raw = env[setting]?.trim() || fallback;
	const origin = URL.canParse(raw) ? new URL(raw) : null;
	if (origin?.protocol !== "http:" || !(origin.hostname === "app" || isLoopback(origin.hostname)) || origin.username || origin.password) throw new Error(`${setting} must be an http:// address at app, 127.0.0.1 or ::1, with no user or password.`);
	return {
		url,
		token: need("OPSCREW_RADIO_AGENT_TOKEN"),
		stationId,
		stack,
		stackUrl: origin.origin
	};
}
function reporter(log) {
	let last = "";
	return (problem) => {
		if (problem && problem !== last) log(problem);
		last = problem;
	};
}
function createAgent(config, deps, redact) {
	const log = (message) => deps.log(redact(message));
	const stackProblem = reporter(log);
	const stack = STACKS[config.stack];
	const radiosrvProblem = reporter(log);
	const heartbeatUrl = `${config.url}/agent/stations/${config.stationId}/heartbeat`;
	const messageOf = async (answer) => {
		try {
			const text = await readCapped(answer.body, MAX_REFUSAL_BYTES);
			const message = text === null ? null : JSON.parse(text)?.message;
			return typeof message === "string" ? redact(message).slice(0, MAX_MESSAGE) : "";
		} catch {
			return "";
		}
	};
	const send = async (body, signal) => {
		try {
			const answer = await deps.fetch(heartbeatUrl, {
				method: "POST",
				headers: {
					authorization: `Bearer ${config.token}`,
					"content-type": "application/json"
				},
				body: JSON.stringify(body),
				redirect: "error",
				signal
			});
			if (answer.status >= 400 && answer.status < 500) {
				const message = await messageOf(answer);
				radiosrvProblem(`RadioSrv refused the heartbeat (${answer.status}).${message ? ` RadioSrv says: ${message}` : ""}`);
				return false;
			}
			await answer.body?.cancel().catch(() => {});
			if (answer.status >= 200 && answer.status < 300) {
				radiosrvProblem("");
				return true;
			}
			radiosrvProblem(`RadioSrv answered ${answer.status}; the agent keeps trying.`);
		} catch {
			if (!signal.aborted) radiosrvProblem("RadioSrv could not be reached; the agent keeps trying.");
		}
		return false;
	};
	const heartbeat = async (signal) => {
		const reading = await stack.read(config.stackUrl, deps, signal);
		if (signal.aborted) return false;
		if (reading.status === "stopped") {
			const problem = "problem" in reading ? reading.problem : void 0;
			stackProblem(problem ? `${stack.name} at ${config.stackUrl} ${problem}; the station shows stopped.` : `${stack.name} doesn't answer at ${config.stackUrl}; the station shows stopped.`);
		} else if (reading.status === "unknown") stackProblem(`${stack.page} at ${config.stackUrl} ${reading.problem}; the station shows unknown.`);
		else stackProblem("");
		return send(heartbeatOf(reading, redact), signal);
	};
	const run = async (signal) => {
		while (!signal.aborted) {
			await heartbeat(signal);
			await deps.sleep(HEARTBEAT_MS, signal);
		}
	};
	return {
		heartbeat,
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
const WITHHELD = "<withheld: it looked like it held a secret>";
const SECRET_NAME = /pass|pwd|token|secret|key|credential|auth/i;
const MIN_SECRET_LENGTH = 6;
function knownSecrets(token, env) {
	const values = [token];
	for (const [name, value] of Object.entries(env)) if (value && SECRET_NAME.test(name)) values.push(value);
	return [...new Set(values.filter((v) => v.length >= MIN_SECRET_LENGTH))].sort((a, b) => b.length - a.length);
}
function redactor(secrets) {
	return (text) => {
		let masked = maskSecretShapes(text);
		for (const secret of secrets) masked = masked.split(secret).join(MASK);
		return findSecretShapes(masked).length > 0 ? WITHHELD : masked;
	};
}
// src/main.ts
const REQUEST_TIMEOUT_MS = 1e4;
const write = (message) => process.stderr.write(`opscrew-radio-agent: ${message}\n`);
const deps = {
	fetch: (url, init) => fetch(url, {
		...init,
		signal: AbortSignal.any([init.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
	}),
	sleep: (ms, signal) => setTimeout(ms, void 0, { signal }).catch(() => {}),
	log: write
};
try {
	const config = configFrom(process.env);
	const agent = createAgent(config, deps, redactor(knownSecrets(config.token, process.env)));
	const stop = new AbortController();
	process.once("SIGTERM", () => stop.abort());
	process.once("SIGINT", () => stop.abort());
	await agent.run(stop.signal);
} catch (error) {
	write(redactor(knownSecrets("", process.env))(error instanceof Error ? error.message : "it stopped on an unexpected error."));
	process.exitCode = 1;
}
export {};
