/**
 * Reusable, versioned optional game-control descriptors for shared templates and LinuxGSM
 * overlays (issue #45), aligned with OpsCrew Core 091 and ADR 0043 (2026-12-17 amendment on
 * individually granted typed controls; parity verified against OpsCrew core commit
 * `2adb62f0e12892d1edfd5025d29d6940bcc2c1d3`, `packages/plan-schema/src/game-server.ts`).
 *
 * A descriptor is declarative UI and capability metadata only: it never carries shell commands,
 * scripts, arbitrary URLs, or secrets. Every object is strict (`z.strictObject`) so unknown
 * executable or credential fields fail closed.
 */
import { z } from "zod";
import { findSecretShapes, isCredentialName } from "./secrets";
import { plainTextProblem } from "./smtp";

/** The only supported schema version for optional game control descriptors and references. */
export const GAME_CONTROLS_SCHEMA_VERSION = 1;

/** Path of the committed shared game-control descriptor catalog at the repository root. */
export const GAME_CONTROLS_CATALOG_FILE = "catalog/game-controls.yaml";

/**
 * Limits aligned with OpsCrew Core 091 (`GAME_CONTROL_LIMITS` in
 * `packages/plan-schema/src/game-server.ts`, commit `2adb62f0e12892d1edfd5025d29d6940bcc2c1d3`)
 * and bounded UI metadata.
 */
export const GAME_CONTROL_LIMITS = {
  /** Maximum descriptors or control references per template or overlay. */
  controls: 32,
  /** Highest control descriptor version (1..999). */
  version: 999,
  /** Maximum typed inputs per control descriptor. */
  inputsPerControl: 16,
  /** Maximum characters for a control or input label. */
  labelLength: 80,
  /** Maximum characters for a control or input description. */
  descriptionLength: 300,
  /** Maximum characters for a confirmation prompt. */
  promptLength: 200,
  /** Maximum characters for a `string` input's `maxLength` and default (matches core 091). */
  stringLength: 128,
  /** Maximum characters for a `string` input's `pattern` regex (templates-only ReDoS guard). */
  patternLength: 256,
  /**
   * Maximum branching choice points (`*`, `+`, non-lazy `?`, `{n,}`, `{n,m}` with `m > n`, `|`)
   * per `pattern` (templates-only ReDoS guard), unless together they are few ways to try.
   */
  maxChoicePoints: 3,
  /**
   * The ways to try, all choice points multiplied, up to which a pattern may have more of them. Far
   * below what three unbounded ones give on the longest input, so it allows nothing slower.
   */
  maxWaysToMatch: 10_000,
  /** Maximum allowed values for an `enum` input (matches core 091). */
  enumValues: 32,
  /** Maximum characters per `enum` value (matches core 091). */
  enumValueLength: 64,
} as const;

/**
 * Stable namespaced control ID, matching Core 091 (`GAME_CONTROL_ID_RE`): two lowercase
 * kebab-case segments of 2..32 chars joined by a dot, e.g. `players.kick`, `world.backup-now`.
 */
export const GAME_CONTROL_ID_RE = /^[a-z][a-z0-9-]{1,31}\.[a-z][a-z0-9-]{1,31}$/;

/**
 * Stable typed input key, matching Core 091 (`GAME_CONTROL_PARAM_NAME_RE`): lowercase letter
 * followed by up to 31 ASCII letters/digits, e.g. `durationSeconds`, `tail`, `playerId`.
 */
export const GAME_CONTROL_INPUT_KEY_RE = /^[a-z][a-zA-Z0-9]{0,31}$/;

/** Supported game server runtimes (aligned with Core 091 / ADR 0043). */
export const GAME_CONTROL_RUNTIMES = ["docker", "linuxgsm"] as const;
export const GameControlRuntimeSchema = z.enum(GAME_CONTROL_RUNTIMES);
export type GameControlRuntime = z.infer<typeof GameControlRuntimeSchema>;

/** Supported game server console delivery modes (aligned with Core 091 / ADR 0043). */
export const GAME_CONTROL_CONSOLES = ["attach", "linuxgsm", "rcon"] as const;
export const GameControlConsoleSchema = z.enum(GAME_CONTROL_CONSOLES);
export type GameControlConsole = z.infer<typeof GameControlConsoleSchema>;

/**
 * Closed allowlist of capability prerequisites aligned with Core 091 / ADR 0043
 * (`packages/plan-schema/src/game-server.ts`, commit `2adb62f0e12892d1edfd5025d29d6940bcc2c1d3`,
 * plus ADR 0043's 2026-12-17 amendment naming `rcon.protocol: source | bercon` and player
 * moderation controls). Arbitrary capability strings are refused.
 */
export const GAME_CONTROL_CAPABILITIES = [
  "start",
  "stop",
  "restart",
  "status",
  "console",
  "console-stream",
  "world-backup",
  "game-update",
  "rcon",
  "rcon.source",
  "rcon.bercon",
  "roster",
  "moderation",
  "moderation.kick",
  "moderation.ban",
  "moderation.ban-permanent",
  "moderation.unban",
  "query.a2s",
] as const;
export const GameControlCapabilitySchema = z.enum(GAME_CONTROL_CAPABILITIES);
export type GameControlCapability = z.infer<typeof GameControlCapabilitySchema>;

/** Confirmation severity kinds, ordered from least to most severe. */
export const GAME_CONTROL_CONFIRMATION_KINDS = [
  "standard",
  "player-impact",
  "destructive",
] as const;
export const GameControlConfirmationKindSchema = z.enum(GAME_CONTROL_CONFIRMATION_KINDS);
export type GameControlConfirmationKind = z.infer<typeof GameControlConfirmationKindSchema>;

const CONFIRMATION_SEVERITY: Readonly<Record<GameControlConfirmationKind, number>> = {
  standard: 0,
  "player-impact": 1,
  destructive: 2,
};

/**
 * Exhaustive minimum confirmation severity per allowlisted capability. Every entry in
 * {@link GAME_CONTROL_CAPABILITIES} must be classified here (`satisfies` fails typecheck
 * if a new capability is added without choosing its minimum confirmation level).
 */
export const CAPABILITY_MIN_CONFIRMATION = Object.freeze({
  start: "standard",
  stop: "player-impact",
  restart: "player-impact",
  status: "standard",
  console: "standard",
  "console-stream": "standard",
  "world-backup": "player-impact",
  "game-update": "player-impact",
  rcon: "standard",
  "rcon.source": "standard",
  "rcon.bercon": "standard",
  roster: "standard",
  // Fail-closed: umbrella moderation capability in Core 091 covers kick/ban.
  moderation: "destructive",
  "moderation.kick": "player-impact",
  "moderation.ban": "destructive",
  "moderation.ban-permanent": "destructive",
  "moderation.unban": "standard",
  "query.a2s": "standard",
} as const satisfies Record<GameControlCapability, GameControlConfirmationKind>);

/**
 * URL schemes forbidden inside control descriptor text and defaults:
 * - any `<scheme>://` URI (`http://`, `https://`, `smb://`, `ldap://`, `file://`, ...);
 * - `javascript:`, `vbscript:`, `mailto:`;
 * - `data:` URIs with `,` or `;` parameters (avoids false positives on prose like `"Back up data: world"`).
 */
const URL_SCHEME_RE =
  /\b[a-z][a-z0-9+.-]*:\/\/|\b(?:javascript|vbscript|mailto):|\bdata:[^\s]*[;,]/i;

/** Shell/script injection syntax forbidden inside control descriptor text and defaults. */
const SHELL_OR_SCRIPT_RE = /`|\$\(|\$\{|&&|\|\||;|>>|<<|\||#!|<\s*script\b/i;

/**
 * Checks that `text` is safe plain-English UI text or a safe scalar default:
 * - no control characters or lone surrogates (`plainTextProblem`);
 * - no URLs (`<scheme>://`, `javascript:`, `vbscript:`, `mailto:`, `data:<mime>;...`);
 * - no secret-shaped literals (`findSecretShapes`);
 * - no shell/script metacharacters (backticks, `$(`, `${`, `&&`, `||`, `;`, `|`, `>>`, `<<`, `#!`, `<script`).
 */
export function safeControlTextProblem(text: string): string | undefined {
  const plain = plainTextProblem(text);
  if (plain !== undefined) return plain;
  if (URL_SCHEME_RE.test(text)) {
    return "must not contain URLs; keep control descriptors plain text without links";
  }
  if (SHELL_OR_SCRIPT_RE.test(text)) {
    return "must not contain shell or script syntax; control descriptors are declarative metadata only";
  }
  const [secret] = findSecretShapes(text);
  if (secret !== undefined) {
    return `looks like ${secret.shape}; control descriptors must never contain secrets`;
  }
  return undefined;
}

/** Bounded safe plain-English string schema. */
function safeTextSchema(max: number, what: string) {
  return z
    .string()
    .trim()
    .min(1, { message: `${what} must not be empty` })
    .max(max, { message: `${what} must be at most ${max} characters` })
    .superRefine((text, ctx) => {
      const problem = safeControlTextProblem(text);
      if (problem !== undefined) ctx.addIssue({ code: "custom", message: problem });
    });
}

const SafeLabelSchema = safeTextSchema(GAME_CONTROL_LIMITS.labelLength, "label");
const SafeDescriptionSchema = safeTextSchema(GAME_CONTROL_LIMITS.descriptionLength, "description");
const SafePromptSchema = safeTextSchema(GAME_CONTROL_LIMITS.promptLength, "prompt");
const SafeEnumValueSchema = safeTextSchema(GAME_CONTROL_LIMITS.enumValueLength, "enum value");

/**
 * Structural ReDoS guard for `string` input patterns: rejects backreferences (`\1`..`\9`,
 * `\k<...>`), lookarounds (`(?=`, `(?!`, `(?<=`, `(?<!`), adjacent quantifiers (`a++`, `a**`,
 * `a+*`), quantified groups containing any quantifier (including non-lazy `?`, `{n,m}`, `{n,}`)
 * or alternation (`(a+)+`, `(a|aa)*`, `([a-z]+)+`, `(a?a?)+`, `(?:a?){1,128}`), and more than
 * {@link GAME_CONTROL_LIMITS.maxChoicePoints} branching choice points (`*`, `+`, non-lazy `?`,
 * `{n,}`, `{n,m}` with `m > n`, or `|` at any depth) unless all are bounded and together at most
 * {@link GAME_CONTROL_LIMITS.maxWaysToMatch} ways to try. Respects escapes and `[...]` character
 * classes.
 */
function redosPatternProblem(pattern: string): string | undefined {
  let inClass = false;
  let prevWasQuantifier = false;
  let choicePoints = 0;
  let waysToMatch = 1;
  let justClosedGroup: { hasQuantifier: boolean; hasAlternation: boolean } | undefined;
  const groupStack: { hasQuantifier: boolean; hasAlternation: boolean }[] = [];

  /** `ways`: how many a single choice point has, Infinity for an unbounded one. */
  const addChoicePoint = (ways: number): string | undefined => {
    choicePoints++;
    waysToMatch *= ways;
    if (
      choicePoints > GAME_CONTROL_LIMITS.maxChoicePoints &&
      waysToMatch > GAME_CONTROL_LIMITS.maxWaysToMatch
    ) {
      return `must not use more than ${GAME_CONTROL_LIMITS.maxChoicePoints} branching choice points (\`*\`, \`+\`, \`?\`, variable \`{n,m}\`, or \`|\`), which can cause exponential or polynomial backtracking`;
    }
    return undefined;
  };

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i] ?? "";

    if (ch === "\\") {
      const next = pattern[i + 1] ?? "";
      if (!inClass) {
        if ((next >= "1" && next <= "9") || next === "k") {
          return "must not use backreferences (`\\1`..`\\9` or `\\k<...>`)";
        }
      }
      prevWasQuantifier = false;
      justClosedGroup = undefined;
      // Unicode code point (`\u{hex}`) and property (`\p{name}`, `\P{name}`) escapes are a single
      // escaped atom; skip only well-formed brace payloads so `{...}` is not parsed as a quantifier.
      if (next === "u") {
        const hexBrace = /^\{[0-9A-Fa-f]{1,6}\}/.exec(pattern.slice(i + 2));
        if (hexBrace !== null) {
          i += 1 + hexBrace[0].length;
          continue;
        }
      } else if (next === "p" || next === "P") {
        const propBrace = /^\{[A-Za-z0-9_=]+\}/.exec(pattern.slice(i + 2));
        if (propBrace !== null) {
          i += 1 + propBrace[0].length;
          continue;
        }
      }
      i++;
      continue;
    }

    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }

    if (ch === "[") {
      inClass = true;
      prevWasQuantifier = false;
      justClosedGroup = undefined;
      continue;
    }

    if (ch === "(") {
      if (pattern[i + 1] === "?") {
        const after = pattern.slice(i + 2, i + 4);
        if (after.startsWith("=") || after.startsWith("!") || after === "<=" || after === "<!") {
          return "must not use lookaround assertions (`(?=`, `(?!`, `(?<=`, `(?<!`)";
        }
        // Advance past non-capturing `(?:` or named `(?<name>` group headers so `?` is not
        // miscounted as a quantifier; explicitly reject ES2025 inline modifiers like `(?i:...)`
        // for deterministic cross-runtime validation across Node 22, Node 24, and browsers.
        if (pattern[i + 2] === ":") {
          i += 2;
        } else if (/^[a-zA-Z-]+:/.test(pattern.slice(i + 2))) {
          return "inline regex modifiers like `(?i:...)` are not allowed for cross-runtime compatibility";
        } else if (pattern[i + 2] === "<") {
          const endName = pattern.indexOf(">", i + 3);
          if (endName > i + 2) i = endName;
        }
      }
      groupStack.push({ hasQuantifier: false, hasAlternation: false });
      prevWasQuantifier = false;
      justClosedGroup = undefined;
      continue;
    }

    if (ch === ")") {
      const closed = groupStack.pop();
      justClosedGroup = closed;
      prevWasQuantifier = false;
      if (closed !== undefined && groupStack.length > 0) {
        const parent = groupStack[groupStack.length - 1];
        if (parent !== undefined) {
          if (closed.hasQuantifier) parent.hasQuantifier = true;
          if (closed.hasAlternation) parent.hasAlternation = true;
        }
      }
      continue;
    }

    if (ch === "|") {
      const limitProblem = addChoicePoint(2);
      if (limitProblem !== undefined) return limitProblem;
      const top = groupStack[groupStack.length - 1];
      if (top !== undefined) top.hasAlternation = true;
      prevWasQuantifier = false;
      justClosedGroup = undefined;
      continue;
    }

    const braceMatch = ch === "{" ? /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(i)) : null;
    const isBraceQuantifier = braceMatch !== null;
    const isUnbounded =
      ch === "*" || ch === "+" || (braceMatch?.[0].includes(",") === true && braceMatch[2] === "");
    const braceMin = braceMatch !== null ? Number(braceMatch[1]) : 0;
    const braceMax =
      braceMatch !== null
        ? braceMatch[2] !== undefined && braceMatch[2] !== ""
          ? Number(braceMatch[2])
          : braceMin
        : 0;
    const isVariableRange =
      braceMatch?.[0].includes(",") === true && (braceMatch[2] === "" || braceMax > braceMin);
    const isRepeating = isUnbounded || (braceMatch !== null && braceMax > 1);

    if (ch === "*" || ch === "+" || isBraceQuantifier) {
      if (prevWasQuantifier) {
        return "must not use adjacent quantifiers (such as `++` or `+*`), which can cause catastrophic backtracking";
      }
      if (isUnbounded || isVariableRange) {
        const limitProblem = addChoicePoint(isUnbounded ? Infinity : braceMax - braceMin + 1);
        if (limitProblem !== undefined) return limitProblem;
      }
      if (
        isRepeating &&
        justClosedGroup !== undefined &&
        (justClosedGroup.hasQuantifier || justClosedGroup.hasAlternation)
      ) {
        return "must not quantify a group that contains a quantifier or alternation (such as `(a+)+`, `(a|aa)*`, `(a?a?)+`, or `(?:a?){1,128}`), which can cause catastrophic backtracking";
      }
      const top = groupStack[groupStack.length - 1];
      if (top !== undefined) top.hasQuantifier = true;
      if (braceMatch !== null) {
        i += braceMatch[0].length - 1;
      }
      prevWasQuantifier = true;
      justClosedGroup = undefined;
      continue;
    }

    if (ch === "?") {
      if (prevWasQuantifier) {
        // Lazy modifier on the preceding quantifier (e.g. `+?`, `*?`, `??`, `}?`).
        prevWasQuantifier = false;
      } else {
        // Non-lazy `?` quantifier counts as a choice point and a quantifier inside its enclosing group.
        const limitProblem = addChoicePoint(2);
        if (limitProblem !== undefined) return limitProblem;
        const top = groupStack[groupStack.length - 1];
        if (top !== undefined) top.hasQuantifier = true;
        prevWasQuantifier = true;
      }
      justClosedGroup = undefined;
      continue;
    }

    prevWasQuantifier = false;
    justClosedGroup = undefined;
  }

  return undefined;
}

/**
 * Validates a `string` input's anchored regular expression, matching Core 091's
 * `controlPatternIssue` plus ReDoS structural guards:
 * - at most 256 characters;
 * - must start with `^`, end with an unescaped `$`;
 * - must compile as a JS RegExp with the `u` flag both directly and wrapped in `^(?:...)$`;
 * - must not contain nested/adjacent quantifiers, backreferences, or lookarounds.
 */
export function controlPatternProblem(pattern: string): string | undefined {
  if (pattern.length > GAME_CONTROL_LIMITS.patternLength) {
    return `must be at most ${GAME_CONTROL_LIMITS.patternLength} characters`;
  }
  const escapes = /(\\*)\$$/.exec(pattern)?.[1];
  if (!pattern.startsWith("^") || escapes === undefined || escapes.length % 2 === 1) {
    return "must start with ^ and end with $, so it bounds the whole value, such as ^[A-Za-z0-9-]+$";
  }
  const redos = redosPatternProblem(pattern);
  if (redos !== undefined) return redos;
  try {
    new RegExp(pattern, "u");
    new RegExp(`^(?:${pattern})$`, "u");
  } catch {
    return "is not a valid JavaScript regular expression with the u flag";
  }
  return undefined;
}

const AnchoredPatternSchema = z.string().superRefine((pattern, ctx) => {
  const problem = controlPatternProblem(pattern);
  if (problem !== undefined) ctx.addIssue({ code: "custom", message: problem });
});

/** Stable control descriptor ID schema. */
export const GameControlIdSchema = z.string().regex(GAME_CONTROL_ID_RE, {
  message:
    "must be a namespaced id such as `players.kick` or `world.backup-now`: two lowercase segments of 2 to 32 letters, digits or hyphens joined by a dot",
});

/** Safe input key schema: strict identifier and never credential/secret-shaped. */
export const GameControlInputKeySchema = z
  .string()
  .regex(GAME_CONTROL_INPUT_KEY_RE, {
    message:
      "must start with a lower-case letter and hold up to 32 ASCII letters or digits, such as `durationSeconds`",
  })
  .refine((key) => !isCredentialName(key), {
    message:
      "looks like a credential or secret; game controls must never accept secrets or passwords as inputs",
  });

/** Rejects duplicate items in an array of strings. */
function uniqueStrings<T extends z.ZodType<string>>(schema: T, noun: string) {
  return z
    .array(schema)
    .min(1, { message: `must list at least one ${noun}` })
    .superRefine((items, ctx) => {
      const seen = new Set<string>();
      for (const [index, item] of items.entries()) {
        if (seen.has(item)) {
          ctx.addIssue({
            code: "custom",
            path: [index],
            message: `duplicate ${noun} \`${item}\`; list each ${noun} once`,
          });
        }
        seen.add(item);
      }
    });
}

/** Capability prerequisites for an optional game control. */
export const GameControlRequiresSchema = z.strictObject({
  /** Runtimes on which this control can be offered. */
  runtimes: uniqueStrings(GameControlRuntimeSchema, "runtime").optional(),
  /** Console delivery modes compatible with this control. */
  console: uniqueStrings(GameControlConsoleSchema, "console mode").optional(),
  /** Non-empty allowlisted agent/game capabilities required by this control. */
  capabilities: uniqueStrings(GameControlCapabilitySchema, "capability"),
});
export type GameControlRequires = z.infer<typeof GameControlRequiresSchema>;

/** Confirmation metadata for an optional game control. */
export const GameControlConfirmationSchema = z
  .strictObject({
    /** Whether the dashboard must require explicit operator confirmation before running. */
    required: z.boolean(),
    /** Impact category for confirmation UI styling and guardrails. */
    kind: GameControlConfirmationKindSchema,
    /** Optional plain-English confirmation prompt shown to the operator. */
    prompt: SafePromptSchema.optional(),
    /** Whether the confirmation UI should warn when players are currently connected. */
    warnActivePlayers: z.boolean().optional(),
  })
  .superRefine((confirmation, ctx) => {
    if (confirmation.kind !== "standard" && !confirmation.required) {
      ctx.addIssue({
        code: "custom",
        path: ["required"],
        message: `must be true when confirmation kind is \`${confirmation.kind}\``,
      });
    }
    if (confirmation.warnActivePlayers === true && !confirmation.required) {
      ctx.addIssue({
        code: "custom",
        path: ["required"],
        message: "must be true when `warnActivePlayers` is true",
      });
    }
  });
export type GameControlConfirmation = z.infer<typeof GameControlConfirmationSchema>;

/** Safe override for confirmation metadata (tightening only, checked at resolution time). */
export const GameControlConfirmationOverrideSchema = z.strictObject({
  required: z.boolean().optional(),
  kind: GameControlConfirmationKindSchema.optional(),
  prompt: SafePromptSchema.optional(),
  warnActivePlayers: z.boolean().optional(),
});
export type GameControlConfirmationOverride = z.infer<typeof GameControlConfirmationOverrideSchema>;

const inputBase = {
  key: GameControlInputKeySchema,
  label: SafeLabelSchema,
  description: SafeDescriptionSchema.optional(),
  required: z.boolean(),
};

const StringDefaultSchema = z
  .string()
  .max(GAME_CONTROL_LIMITS.stringLength, {
    message: `must be at most ${GAME_CONTROL_LIMITS.stringLength} characters`,
  })
  .superRefine((value, ctx) => {
    const problem = safeControlTextProblem(value);
    if (problem !== undefined) ctx.addIssue({ code: "custom", message: problem });
  });

/** One typed input constraint on a game control descriptor. */
export const GameControlInputSchema = z.discriminatedUnion("type", [
  z
    .strictObject({
      ...inputBase,
      type: z.literal("string"),
      minLength: z.int().min(0).max(GAME_CONTROL_LIMITS.stringLength).optional(),
      maxLength: z.int().min(1).max(GAME_CONTROL_LIMITS.stringLength),
      pattern: AnchoredPatternSchema.optional(),
      default: StringDefaultSchema.optional(),
    })
    .superRefine((input, ctx) => {
      const minLength = input.minLength ?? 0;
      if (minLength > input.maxLength) {
        ctx.addIssue({
          code: "custom",
          path: ["minLength"],
          message: "must not exceed `maxLength`",
        });
      }
      if (input.default !== undefined) {
        const lengthOk =
          input.default.length >= minLength && input.default.length <= input.maxLength;
        if (!lengthOk) {
          ctx.addIssue({
            code: "custom",
            path: ["default"],
            message: `length (${input.default.length}) must be between ${minLength} and ${input.maxLength}`,
          });
        } else if (
          input.pattern !== undefined &&
          controlPatternProblem(input.pattern) === undefined &&
          !new RegExp(`^(?:${input.pattern})$`, "u").test(input.default)
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["default"],
            message: "does not match `pattern`",
          });
        }
      }
    }),
  z
    .strictObject({
      ...inputBase,
      type: z.literal("integer"),
      min: z.int(),
      max: z.int(),
      default: z.int().optional(),
    })
    .superRefine((input, ctx) => {
      if (input.min > input.max) {
        ctx.addIssue({ code: "custom", path: ["min"], message: "must not exceed `max`" });
      }
      if (input.default !== undefined && (input.default < input.min || input.default > input.max)) {
        ctx.addIssue({
          code: "custom",
          path: ["default"],
          message: `must be between ${input.min} and ${input.max}`,
        });
      }
    }),
  z
    .strictObject({
      ...inputBase,
      type: z.literal("number"),
      min: z.number().finite(),
      max: z.number().finite(),
      default: z.number().finite().optional(),
    })
    .superRefine((input, ctx) => {
      if (input.min > input.max) {
        ctx.addIssue({ code: "custom", path: ["min"], message: "must not exceed `max`" });
      }
      if (input.default !== undefined && (input.default < input.min || input.default > input.max)) {
        ctx.addIssue({
          code: "custom",
          path: ["default"],
          message: `must be between ${input.min} and ${input.max}`,
        });
      }
    }),
  z.strictObject({
    ...inputBase,
    type: z.literal("boolean"),
    default: z.boolean().optional(),
  }),
  z
    .strictObject({
      ...inputBase,
      type: z.literal("enum"),
      values: uniqueStrings(SafeEnumValueSchema, "enum value").max(GAME_CONTROL_LIMITS.enumValues),
      default: SafeEnumValueSchema.optional(),
    })
    .superRefine((input, ctx) => {
      if (input.default !== undefined && !input.values.includes(input.default)) {
        ctx.addIssue({
          code: "custom",
          path: ["default"],
          message: `must be one of: ${input.values.join(", ")}`,
        });
      }
    }),
]);
export type GameControlInput = z.infer<typeof GameControlInputSchema>;

/** Safe override for an existing typed input (tightening only, checked against base descriptor). */
export const GameControlInputOverrideSchema = z.strictObject({
  key: GameControlInputKeySchema,
  type: z.enum(["string", "integer", "number", "boolean", "enum"]).optional(),
  label: SafeLabelSchema.optional(),
  description: SafeDescriptionSchema.optional(),
  required: z.boolean().optional(),
  minLength: z.int().min(0).max(GAME_CONTROL_LIMITS.stringLength).optional(),
  maxLength: z.int().min(1).max(GAME_CONTROL_LIMITS.stringLength).optional(),
  pattern: AnchoredPatternSchema.optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  values: uniqueStrings(SafeEnumValueSchema, "enum value")
    .max(GAME_CONTROL_LIMITS.enumValues)
    .optional(),
  default: z.union([StringDefaultSchema, z.number().finite(), z.boolean()]).optional(),
});
export type GameControlInputOverride = z.infer<typeof GameControlInputOverrideSchema>;

/** One reusable, versioned optional game-control descriptor. */
export const GameControlDescriptorSchema = z
  .strictObject({
    /** Stable namespaced ID, e.g. `players.kick` or `world.backup-now`. */
    id: GameControlIdSchema,
    /** Control version (1..999, default 1), aligned with Core 091. */
    version: z.int().min(1).max(GAME_CONTROL_LIMITS.version).default(1),
    /** Plain-English label shown in the dashboard UI. */
    label: SafeLabelSchema,
    /** Plain-English description of what the control does. */
    description: SafeDescriptionSchema,
    /** Optional non-empty typed input constraints (omit `inputs` when a control takes no parameters). */
    inputs: z
      .array(GameControlInputSchema)
      .min(1, { message: "must list at least one input, or omit `inputs`" })
      .max(GAME_CONTROL_LIMITS.inputsPerControl)
      .superRefine((inputs, ctx) => {
        const seen = new Set<string>();
        for (const [index, input] of inputs.entries()) {
          if (seen.has(input.key)) {
            ctx.addIssue({
              code: "custom",
              path: [index, "key"],
              message: `duplicate input key \`${input.key}\`; give each input its own key`,
            });
          }
          seen.add(input.key);
        }
      })
      .optional(),
    /** Capability and runtime prerequisites for offering this control. */
    requires: GameControlRequiresSchema,
    /** Confirmation requirements shown before executing this control. */
    confirmation: GameControlConfirmationSchema,
  })
  .superRefine((descriptor, ctx) => {
    let minKind: GameControlConfirmationKind = "standard";
    let requiringCap: GameControlCapability | undefined;
    for (const cap of descriptor.requires.capabilities) {
      const capMin = CAPABILITY_MIN_CONFIRMATION[cap];
      if (CONFIRMATION_SEVERITY[capMin] > CONFIRMATION_SEVERITY[minKind]) {
        minKind = capMin;
        requiringCap = cap;
      }
    }
    if (minKind === "standard" || requiringCap === undefined) return;

    if (!descriptor.confirmation.required && descriptor.confirmation.kind === "standard") {
      ctx.addIssue({
        code: "custom",
        path: ["confirmation", "required"],
        message: `must be true when requiring capability \`${requiringCap}\``,
      });
    }
    if (CONFIRMATION_SEVERITY[descriptor.confirmation.kind] < CONFIRMATION_SEVERITY[minKind]) {
      const allowed =
        minKind === "destructive" ? "`destructive`" : "`player-impact` or `destructive`";
      ctx.addIssue({
        code: "custom",
        path: ["confirmation", "kind"],
        message: `must be ${allowed} when requiring capability \`${requiringCap}\``,
      });
    }
  });
export type GameControlDescriptor = z.infer<typeof GameControlDescriptorSchema>;

/** Rejects duplicate control IDs in an array of descriptors or references. */
function checkUniqueControlIds(
  items: readonly { readonly id: string }[],
  ctx: z.RefinementCtx,
  noun: string,
): void {
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (seen.has(item.id)) {
      ctx.addIssue({
        code: "custom",
        path: [index, "id"],
        message: `duplicate ${noun} id \`${item.id}\`; list each control once`,
      });
    }
    seen.add(item.id);
  }
}

/** A reusable, versioned catalog of game-control descriptors (`catalog/game-controls.yaml`). */
export const GameControlCatalogSchema = z.strictObject({
  /** Schema version envelope; unsupported versions are refused. */
  schemaVersion: z.literal(GAME_CONTROLS_SCHEMA_VERSION, {
    error: `must be ${GAME_CONTROLS_SCHEMA_VERSION}: unsupported game controls schemaVersion`,
  }),
  /** Reusable control descriptors, unique by `id` (may be empty until controls are added). */
  descriptors: z
    .array(GameControlDescriptorSchema)
    .max(GAME_CONTROL_LIMITS.controls, {
      message: `may list at most ${GAME_CONTROL_LIMITS.controls} control descriptors`,
    })
    .superRefine((descriptors, ctx) => checkUniqueControlIds(descriptors, ctx, "descriptor")),
});
export type GameControlCatalog = z.infer<typeof GameControlCatalogSchema>;

/** Reference to a shared control descriptor with version pin and optional safe overrides. */
export const GameControlRefSchema = z.strictObject({
  /** ID of the shared control descriptor being enabled. */
  id: GameControlIdSchema,
  /** Pinned descriptor version (1..999); must match the resolved descriptor's `version`. */
  version: z.int().min(1).max(GAME_CONTROL_LIMITS.version),
  /** Optional game-specific label override. */
  label: SafeLabelSchema.optional(),
  /** Optional game-specific description override. */
  description: SafeDescriptionSchema.optional(),
  /** Optional confirmation override (may only keep or strengthen confirmation). */
  confirmation: GameControlConfirmationOverrideSchema.optional(),
  /** Optional input constraint overrides (existing keys only; may only tighten bounds). */
  inputs: z
    .array(GameControlInputOverrideSchema)
    .min(1, { message: "must list at least one input override, or omit `inputs`" })
    .max(GAME_CONTROL_LIMITS.inputsPerControl)
    .superRefine((inputs, ctx) => {
      const seen = new Set<string>();
      for (const [index, input] of inputs.entries()) {
        if (seen.has(input.key)) {
          ctx.addIssue({
            code: "custom",
            path: [index, "key"],
            message: `duplicate input override key \`${input.key}\`; override each input once`,
          });
        }
        seen.add(input.key);
      }
    })
    .optional(),
});
export type GameControlRef = z.infer<typeof GameControlRefSchema>;

/** A non-empty, duplicate-free list of control references (up to 32). */
export const GameControlRefsSchema = z
  .array(GameControlRefSchema)
  .min(1, { message: "must list at least one control reference" })
  .max(GAME_CONTROL_LIMITS.controls, {
    message: `may list at most ${GAME_CONTROL_LIMITS.controls} control references`,
  })
  .superRefine((controls, ctx) => checkUniqueControlIds(controls, ctx, "control"));

/**
 * Optional `gameControls` section on a template (`template.yaml`): defines reusable descriptors,
 * references shared descriptors with safe overrides, or both.
 */
export const TemplateGameControlsSchema = z
  .strictObject({
    /** Schema version envelope; unsupported versions are refused. */
    schemaVersion: z.literal(GAME_CONTROLS_SCHEMA_VERSION, {
      error: `must be ${GAME_CONTROLS_SCHEMA_VERSION}: unsupported game controls schemaVersion`,
    }),
    /** Reusable control descriptors declared by this template. */
    descriptors: z
      .array(GameControlDescriptorSchema)
      .min(1, { message: "must list at least one descriptor, or omit `descriptors`" })
      .max(GAME_CONTROL_LIMITS.controls)
      .superRefine((descriptors, ctx) => checkUniqueControlIds(descriptors, ctx, "descriptor"))
      .optional(),
    /** Control references enabled on this template. */
    controls: GameControlRefsSchema.optional(),
  })
  .superRefine((section, ctx) => {
    if (section.descriptors === undefined && section.controls === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "must declare `descriptors`, `controls`, or both",
      });
      return;
    }
    if (section.descriptors !== undefined && section.controls !== undefined) {
      const byId = new Map(section.descriptors.map((descriptor) => [descriptor.id, descriptor]));
      for (const [index, ref] of section.controls.entries()) {
        const base = byId.get(ref.id);
        if (base === undefined) continue;
        const applied = applyControlOverride(base, ref, `controls[${index}]`);
        if (!applied.ok) {
          for (const problem of applied.problems) {
            ctx.addIssue({
              code: "custom",
              path: ["controls", index],
              message: `${problem.path}: ${problem.message}`,
            });
          }
        }
      }
    }
  });
export type TemplateGameControls = z.infer<typeof TemplateGameControlsSchema>;

/** One validation or resolution problem for optional game controls. */
export interface GameControlProblem {
  path: string;
  message: string;
}

/** Required target context for checking descriptor `requires` during resolution. */
export interface ResolveGameControlsContext {
  runtime: GameControlRuntime;
  console: GameControlConsole;
  /** Whether the target template actually declares RCON (`game.console === "rcon"` with `game.rcon`). */
  hasRcon: boolean;
}

/** Optional extra parameters for {@link resolveGameControls}. */
export interface ResolveGameControlsOptions {
  /**
   * Template-local descriptors combined with the shared catalog. Any local descriptor whose `id`
   * collides with a shared catalog descriptor is rejected (no shadowing).
   */
  localDescriptors?: readonly GameControlDescriptor[];
}

/** A resolved optional game control carrying the un-disguised `baseLabel` from its descriptor. */
export type ResolvedGameControlDescriptor = GameControlDescriptor & {
  /** The original `label` from the underlying descriptor before any per-game override. */
  baseLabel: string;
};

/** Result of resolving control references against a shared descriptor catalog. */
export type ResolveGameControlsResult =
  | { ok: true; controls: ResolvedGameControlDescriptor[] }
  | { ok: false; problems: GameControlProblem[] };

function applyInputOverride(
  base: GameControlInput,
  override: GameControlInputOverride,
  prefix: string,
): { ok: true; input: GameControlInput } | { ok: false; problems: GameControlProblem[] } {
  const problems: GameControlProblem[] = [];
  const fail = (field: string, message: string) =>
    problems.push({ path: `${prefix}.${field}`, message });

  if (override.type !== undefined && override.type !== base.type) {
    fail("type", `cannot change input type from \`${base.type}\` to \`${override.type}\``);
  }
  if (base.required && override.required === false) {
    fail("required", "cannot relax `required` from true to false");
  }

  const common = {
    key: base.key,
    label: override.label ?? base.label,
    ...(override.description !== undefined
      ? { description: override.description }
      : base.description !== undefined
        ? { description: base.description }
        : {}),
    required: override.required ?? base.required,
  };

  if (base.type === "string") {
    if (override.min !== undefined) fail("min", "is not valid for a `string` input");
    if (override.max !== undefined) fail("max", "is not valid for a `string` input");
    if (override.values !== undefined) fail("values", "is not valid for a `string` input");

    const baseMin = base.minLength ?? 0;
    const minLength = override.minLength ?? base.minLength;
    const maxLength = override.maxLength ?? base.maxLength;
    if (override.minLength !== undefined && override.minLength < baseMin) {
      fail("minLength", `cannot lower minLength below base descriptor's ${baseMin}`);
    }
    if (override.maxLength !== undefined && override.maxLength > base.maxLength) {
      fail("maxLength", `cannot raise maxLength above base descriptor's ${base.maxLength}`);
    }
    if ((minLength ?? 0) > maxLength) {
      fail("minLength", `cannot exceed effective maxLength (${maxLength})`);
    }
    if (
      override.pattern !== undefined &&
      base.pattern !== undefined &&
      override.pattern !== base.pattern
    ) {
      fail(
        "pattern",
        "cannot replace an existing `pattern` on a shared descriptor; define a new descriptor instead",
      );
    }
    const pattern = override.pattern ?? base.pattern;
    const effectiveDefault = override.default !== undefined ? override.default : base.default;
    if (effectiveDefault !== undefined) {
      if (typeof effectiveDefault !== "string") {
        fail("default", "must be a string for a `string` input");
      } else {
        const lengthOk =
          effectiveDefault.length >= (minLength ?? 0) && effectiveDefault.length <= maxLength;
        if (!lengthOk) {
          fail(
            "default",
            `length (${effectiveDefault.length}) must stay within ${minLength ?? 0}..${maxLength}`,
          );
        } else if (
          pattern !== undefined &&
          controlPatternProblem(pattern) === undefined &&
          !new RegExp(`^(?:${pattern})$`, "u").test(effectiveDefault)
        ) {
          fail("default", "must match effective `pattern`");
        }
      }
    }
    if (problems.length > 0) return { ok: false, problems };
    return {
      ok: true,
      input: {
        ...common,
        type: "string",
        ...(minLength !== undefined ? { minLength } : {}),
        maxLength,
        ...(pattern !== undefined ? { pattern } : {}),
        ...(typeof effectiveDefault === "string" ? { default: effectiveDefault } : {}),
      },
    };
  }

  if (base.type === "integer" || base.type === "number") {
    if (override.minLength !== undefined) {
      fail("minLength", `is not valid for a \`${base.type}\` input`);
    }
    if (override.maxLength !== undefined) {
      fail("maxLength", `is not valid for a \`${base.type}\` input`);
    }
    if (override.pattern !== undefined) {
      fail("pattern", `is not valid for a \`${base.type}\` input`);
    }
    if (override.values !== undefined) {
      fail("values", `is not valid for a \`${base.type}\` input`);
    }

    const min = override.min ?? base.min;
    const max = override.max ?? base.max;
    if (base.type === "integer") {
      if (override.min !== undefined && !Number.isSafeInteger(override.min)) {
        fail("min", "must be a safe integer for an `integer` input");
      }
      if (override.max !== undefined && !Number.isSafeInteger(override.max)) {
        fail("max", "must be a safe integer for an `integer` input");
      }
    }
    if (override.min !== undefined && override.min < base.min) {
      fail("min", `cannot lower min (${override.min}) below base descriptor's ${base.min}`);
    }
    if (override.max !== undefined && override.max > base.max) {
      fail("max", `cannot raise max (${override.max}) above base descriptor's ${base.max}`);
    }
    if (min > max) {
      fail("min", `cannot exceed effective max (${max})`);
    }
    const effectiveDefault = override.default !== undefined ? override.default : base.default;
    if (effectiveDefault !== undefined) {
      if (typeof effectiveDefault !== "number") {
        fail("default", `must be a number for a \`${base.type}\` input`);
      } else {
        if (base.type === "integer" && !Number.isSafeInteger(effectiveDefault)) {
          fail("default", "must be a safe integer for an `integer` input");
        }
        if (effectiveDefault < min || effectiveDefault > max) {
          fail("default", `must stay within ${min}..${max}`);
        }
      }
    }
    if (problems.length > 0) return { ok: false, problems };
    return {
      ok: true,
      input: {
        ...common,
        type: base.type,
        min,
        max,
        ...(typeof effectiveDefault === "number" ? { default: effectiveDefault } : {}),
      },
    };
  }

  if (base.type === "boolean") {
    if (override.minLength !== undefined) fail("minLength", "is not valid for a `boolean` input");
    if (override.maxLength !== undefined) fail("maxLength", "is not valid for a `boolean` input");
    if (override.pattern !== undefined) fail("pattern", "is not valid for a `boolean` input");
    if (override.min !== undefined) fail("min", "is not valid for a `boolean` input");
    if (override.max !== undefined) fail("max", "is not valid for a `boolean` input");
    if (override.values !== undefined) fail("values", "is not valid for a `boolean` input");

    const effectiveDefault = override.default !== undefined ? override.default : base.default;
    if (effectiveDefault !== undefined && typeof effectiveDefault !== "boolean") {
      fail("default", "must be a boolean for a `boolean` input");
    }
    if (problems.length > 0) return { ok: false, problems };
    return {
      ok: true,
      input: {
        ...common,
        type: "boolean",
        ...(typeof effectiveDefault === "boolean" ? { default: effectiveDefault } : {}),
      },
    };
  }

  // enum
  if (override.minLength !== undefined) fail("minLength", "is not valid for an `enum` input");
  if (override.maxLength !== undefined) fail("maxLength", "is not valid for an `enum` input");
  if (override.pattern !== undefined) fail("pattern", "is not valid for an `enum` input");
  if (override.min !== undefined) fail("min", "is not valid for an `enum` input");
  if (override.max !== undefined) fail("max", "is not valid for an `enum` input");

  const values = override.values ?? base.values;
  if (override.values !== undefined) {
    for (const value of override.values) {
      if (!base.values.includes(value)) {
        fail("values", `value \`${value}\` is not allowed by base descriptor's values`);
      }
    }
  }
  const rawDefault = override.default !== undefined ? override.default : base.default;
  const effectiveDefault = typeof rawDefault === "string" ? rawDefault.trim() : rawDefault;
  if (effectiveDefault !== undefined) {
    if (typeof effectiveDefault !== "string" || !values.includes(effectiveDefault)) {
      fail("default", `must be one of: ${values.join(", ")}`);
    }
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    input: {
      ...common,
      type: "enum",
      values: [...values],
      ...(typeof effectiveDefault === "string" ? { default: effectiveDefault } : {}),
    },
  };
}

/** Applies a single control reference's version pin and safe overrides onto its base descriptor. */
function applyControlOverride(
  base: GameControlDescriptor,
  ref: GameControlRef,
  prefix: string,
): { ok: true; control: GameControlDescriptor } | { ok: false; problems: GameControlProblem[] } {
  const problems: GameControlProblem[] = [];

  if (ref.version !== base.version) {
    problems.push({
      path: `${prefix}.version`,
      message: `pins version ${ref.version}, but descriptor \`${base.id}\` is at version ${base.version}; review the descriptor and update the pinned version`,
    });
  }

  // Confirmation: may only keep or strengthen, never weaken.
  const confOverride = ref.confirmation;
  if (confOverride !== undefined) {
    if (base.confirmation.required && confOverride.required === false) {
      problems.push({
        path: `${prefix}.confirmation.required`,
        message: "cannot disable `confirmation.required` when the base descriptor requires it",
      });
    }
    if (
      confOverride.kind !== undefined &&
      CONFIRMATION_SEVERITY[confOverride.kind] < CONFIRMATION_SEVERITY[base.confirmation.kind]
    ) {
      problems.push({
        path: `${prefix}.confirmation.kind`,
        message: `cannot downgrade confirmation kind from \`${base.confirmation.kind}\` to \`${confOverride.kind}\``,
      });
    }
    if (base.confirmation.warnActivePlayers === true && confOverride.warnActivePlayers === false) {
      problems.push({
        path: `${prefix}.confirmation.warnActivePlayers`,
        message: "cannot disable `warnActivePlayers` when the base descriptor enables it",
      });
    }
  }

  const confirmation: GameControlConfirmation = {
    required: confOverride?.required ?? base.confirmation.required,
    kind: confOverride?.kind ?? base.confirmation.kind,
    ...(confOverride?.prompt !== undefined
      ? { prompt: confOverride.prompt }
      : base.confirmation.prompt !== undefined
        ? { prompt: base.confirmation.prompt }
        : {}),
    ...(confOverride?.warnActivePlayers !== undefined
      ? { warnActivePlayers: confOverride.warnActivePlayers }
      : base.confirmation.warnActivePlayers !== undefined
        ? { warnActivePlayers: base.confirmation.warnActivePlayers }
        : {}),
  };

  // Inputs: only existing keys, tightening only.
  let mergedInputs: GameControlInput[] | undefined = base.inputs?.map((input) => ({ ...input }));
  if (ref.inputs !== undefined) {
    const baseByKey = new Map((base.inputs ?? []).map((input) => [input.key, input]));
    const overrideByKey = new Map<string, { override: GameControlInputOverride; index: number }>();
    for (const [index, override] of ref.inputs.entries()) {
      if (!baseByKey.has(override.key)) {
        problems.push({
          path: `${prefix}.inputs[${index}].key`,
          message: `unknown input key \`${override.key}\` on control \`${base.id}\``,
        });
        continue;
      }
      overrideByKey.set(override.key, { override, index });
    }
    if (base.inputs !== undefined) {
      const nextInputs: GameControlInput[] = [];
      for (const baseInput of base.inputs) {
        const entry = overrideByKey.get(baseInput.key);
        if (entry === undefined) {
          nextInputs.push({ ...baseInput });
          continue;
        }
        const applied = applyInputOverride(
          baseInput,
          entry.override,
          `${prefix}.inputs[${entry.index}]`,
        );
        if (!applied.ok) problems.push(...applied.problems);
        else nextInputs.push(applied.input);
      }
      mergedInputs = nextInputs;
    }
  }

  if (problems.length > 0) return { ok: false, problems };

  return {
    ok: true,
    control: {
      id: base.id,
      version: base.version,
      label: ref.label ?? base.label,
      description: ref.description ?? base.description,
      ...(mergedInputs !== undefined ? { inputs: mergedInputs } : {}),
      requires: {
        ...(base.requires.runtimes !== undefined ? { runtimes: [...base.requires.runtimes] } : {}),
        ...(base.requires.console !== undefined ? { console: [...base.requires.console] } : {}),
        capabilities: [...base.requires.capabilities],
      },
      confirmation,
    },
  };
}

/** Checks a descriptor's prerequisites against the target template/overlay context. */
export function checkControlPrerequisites(
  descriptor: GameControlDescriptor,
  context: ResolveGameControlsContext,
  prefix: string,
): GameControlProblem[] {
  const problems: GameControlProblem[] = [];
  if (
    descriptor.requires.runtimes !== undefined &&
    !descriptor.requires.runtimes.includes(context.runtime)
  ) {
    problems.push({
      path: `${prefix}.id`,
      message: `control \`${descriptor.id}\` requires runtime ${descriptor.requires.runtimes.join(" or ")}, not \`${context.runtime}\``,
    });
  }
  if (
    descriptor.requires.console !== undefined &&
    !descriptor.requires.console.includes(context.console)
  ) {
    problems.push({
      path: `${prefix}.id`,
      message: `control \`${descriptor.id}\` requires console ${descriptor.requires.console.join(" or ")}, not \`${context.console}\``,
    });
  }
  const rconCap = descriptor.requires.capabilities.find(
    (cap) => cap === "rcon" || cap.startsWith("rcon."),
  );
  if (rconCap !== undefined && !context.hasRcon) {
    problems.push({
      path: `${prefix}.id`,
      message: `control \`${descriptor.id}\` requires RCON capability \`${rconCap}\`, but the target does not declare RCON`,
    });
  }
  return problems;
}

/**
 * Resolves a list of control references against a shared descriptor catalog (plus optional
 * non-shadowing template-local descriptors) for a specific target `context`, returning the merged,
 * re-validated, deterministic list of optional game controls or every problem found.
 */
export function resolveGameControls(
  descriptors: readonly GameControlDescriptor[],
  controls: readonly GameControlRef[],
  context: ResolveGameControlsContext,
  options?: ResolveGameControlsOptions,
): ResolveGameControlsResult {
  const problems: GameControlProblem[] = [];

  const sharedById = new Map<string, GameControlDescriptor>();
  for (const [index, descriptor] of descriptors.entries()) {
    const parsed = GameControlDescriptorSchema.safeParse(descriptor);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const suffix = issue.path.length > 0 ? `.${issue.path.join(".")}` : "";
        problems.push({ path: `sharedDescriptors[${index}]${suffix}`, message: issue.message });
      }
      continue;
    }
    if (sharedById.has(parsed.data.id)) {
      problems.push({
        path: `sharedDescriptors[${index}].id`,
        message: `duplicate descriptor id \`${parsed.data.id}\`; list each descriptor once`,
      });
      continue;
    }
    sharedById.set(parsed.data.id, parsed.data);
  }

  const byId = new Map(sharedById);
  const seenLocal = new Set<string>();
  for (const [index, local] of (options?.localDescriptors ?? []).entries()) {
    const parsed = GameControlDescriptorSchema.safeParse(local);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const suffix = issue.path.length > 0 ? `.${issue.path.join(".")}` : "";
        problems.push({
          path: `descriptors[${index}]${suffix}`,
          message: issue.message,
        });
      }
      continue;
    }
    if (sharedById.has(parsed.data.id)) {
      problems.push({
        path: `descriptors[${index}].id`,
        message: `local descriptor \`${parsed.data.id}\` shadows a shared catalog descriptor; reference the shared descriptor instead or choose a distinct id`,
      });
      continue;
    }
    if (seenLocal.has(parsed.data.id)) {
      problems.push({
        path: `descriptors[${index}].id`,
        message: `duplicate local descriptor id \`${parsed.data.id}\`; list each descriptor once`,
      });
      continue;
    }
    seenLocal.add(parsed.data.id);
    byId.set(parsed.data.id, parsed.data);
  }

  if (controls.length > GAME_CONTROL_LIMITS.controls) {
    problems.push({
      path: "controls",
      message: `lists ${controls.length} controls, over the ${GAME_CONTROL_LIMITS.controls} maximum`,
    });
  }

  const seenRefs = new Set<string>();
  const resolved: ResolvedGameControlDescriptor[] = [];

  for (const [index, ref] of controls.entries()) {
    const parsed = GameControlRefSchema.safeParse(ref);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const suffix = issue.path.length > 0 ? `.${issue.path.join(".")}` : "";
        problems.push({ path: `controls[${index}]${suffix}`, message: issue.message });
      }
      continue;
    }
    if (seenRefs.has(parsed.data.id)) {
      problems.push({
        path: `controls[${index}].id`,
        message: `duplicate control reference \`${parsed.data.id}\`; reference each control once`,
      });
      continue;
    }
    seenRefs.add(parsed.data.id);

    const base = byId.get(parsed.data.id);
    if (base === undefined) {
      problems.push({
        path: `controls[${index}].id`,
        message: `unknown control descriptor \`${parsed.data.id}\`; declare it in the shared catalog first`,
      });
      continue;
    }

    const prereqProblems = checkControlPrerequisites(base, context, `controls[${index}]`);
    if (prereqProblems.length > 0) {
      problems.push(...prereqProblems);
      continue;
    }

    const applied = applyControlOverride(base, parsed.data, `controls[${index}]`);
    if (!applied.ok) {
      problems.push(...applied.problems);
      continue;
    }

    // Defense in depth: re-validate the merged descriptor through GameControlDescriptorSchema.
    const verified = GameControlDescriptorSchema.safeParse(applied.control);
    if (!verified.success) {
      for (const issue of verified.error.issues) {
        const suffix = issue.path.length > 0 ? `.${issue.path.join(".")}` : "";
        problems.push({ path: `controls[${index}]${suffix}`, message: issue.message });
      }
      continue;
    }
    resolved.push({ ...verified.data, baseLabel: base.label });
  }

  return problems.length > 0 ? { ok: false, problems } : { ok: true, controls: resolved };
}
