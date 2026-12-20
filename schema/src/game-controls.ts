/**
 * Reusable, versioned optional game-control descriptors for shared templates and LinuxGSM
 * overlays (issue #45), aligned with OpsCrew Core 091 and ADR 0043 (2026-12-17 amendment on
 * individually granted typed controls).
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

/**
 * Limits aligned with OpsCrew Core 091 (`GAME_CONTROL_LIMITS` in
 * `packages/plan-schema/src/game-server.ts`) and bounded UI metadata.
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
  /** Maximum characters for a `string` input's `maxLength` (matches core 091). */
  stringLength: 128,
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
 * Closed allowlist of capability prerequisites aligned with Core 091 / ADR 0043.
 * Arbitrary capability strings are refused.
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
  "rcon.battleye",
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

/** URL schemes forbidden inside control descriptor text and defaults. */
const URL_SCHEME_RE = /\b(?:https?|ftp|file|ssh|ws|wss):\/\/|\b(?:javascript|data):/i;

/** Shell/script injection syntax forbidden inside control descriptor text and defaults. */
const SHELL_OR_SCRIPT_RE = /`|\$\(|\$\{|&&|\|\||;|>>|<<|\||#!|<\s*script\b/i;

/**
 * Checks that `text` is safe plain-English UI text or a safe scalar default:
 * - no control characters or lone surrogates (`plainTextProblem`);
 * - no URLs (`http://`, `https://`, `ftp://`, `file://`, `javascript:`, `data:`);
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
 * Validates a `string` input's anchored regular expression, matching Core 091's
 * `controlPatternIssue`: must start with `^`, end with an unescaped `$`, and compile as a JS
 * RegExp with the `u` flag both directly and wrapped in `^(?:...)$`.
 */
export function controlPatternProblem(pattern: string): string | undefined {
  const escapes = /(\\*)\$$/.exec(pattern)?.[1];
  if (!pattern.startsWith("^") || escapes === undefined || escapes.length % 2 === 1) {
    return "must start with ^ and end with $, so it bounds the whole value, such as ^[A-Za-z0-9-]+$";
  }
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
    .min(1, { message: `must list at least one ${noun}, or omit the field` })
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
  /** Allowlisted agent/game capabilities required by this control. */
  capabilities: uniqueStrings(GameControlCapabilitySchema, "capability").optional(),
});
export type GameControlRequires = z.infer<typeof GameControlRequiresSchema>;

/** Confirmation metadata for an optional game control. */
export const GameControlConfirmationSchema = z.strictObject({
  /** Whether the dashboard must require explicit operator confirmation before running. */
  required: z.boolean(),
  /** Impact category for confirmation UI styling and guardrails. */
  kind: GameControlConfirmationKindSchema,
  /** Optional plain-English confirmation prompt shown to the operator. */
  prompt: SafePromptSchema.optional(),
  /** Whether the confirmation UI should warn when players are currently connected. */
  warnActivePlayers: z.boolean().optional(),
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

const StringDefaultSchema = z.string().superRefine((value, ctx) => {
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
        if (input.default.length < minLength || input.default.length > input.maxLength) {
          ctx.addIssue({
            code: "custom",
            path: ["default"],
            message: `length (${input.default.length}) must be between ${minLength} and ${input.maxLength}`,
          });
        }
        if (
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
export const GameControlDescriptorSchema = z.strictObject({
  /** Stable namespaced ID, e.g. `players.kick` or `world.backup-now`. */
  id: GameControlIdSchema,
  /** Control version (1..999, default 1), aligned with Core 091. */
  version: z.int().min(1).max(GAME_CONTROL_LIMITS.version).default(1),
  /** Plain-English label shown in the dashboard UI. */
  label: SafeLabelSchema,
  /** Plain-English description of what the control does. */
  description: SafeDescriptionSchema,
  /** Optional typed input constraints (unique keys, no secret-shaped names). */
  inputs: z
    .array(GameControlInputSchema)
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

/** A reusable, versioned catalog of game-control descriptors. */
export const GameControlCatalogSchema = z.strictObject({
  /** Schema version envelope; unsupported versions are refused. */
  schemaVersion: z.literal(GAME_CONTROLS_SCHEMA_VERSION, {
    error: `must be ${GAME_CONTROLS_SCHEMA_VERSION}: unsupported game controls schemaVersion`,
  }),
  /** Reusable control descriptors, unique by `id`. */
  descriptors: z
    .array(GameControlDescriptorSchema)
    .min(1, { message: "must list at least one control descriptor" })
    .max(GAME_CONTROL_LIMITS.controls, {
      message: `may list at most ${GAME_CONTROL_LIMITS.controls} control descriptors`,
    })
    .superRefine((descriptors, ctx) => checkUniqueControlIds(descriptors, ctx, "descriptor")),
});
export type GameControlCatalog = z.infer<typeof GameControlCatalogSchema>;

/** Reference to a shared control descriptor with optional safe overrides. */
export const GameControlRefSchema = z.strictObject({
  /** ID of the shared control descriptor being enabled. */
  id: GameControlIdSchema,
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

/** Optional target context for checking descriptor `requires` during resolution. */
export interface ResolveGameControlsContext {
  runtime?: GameControlRuntime;
  console?: GameControlConsole;
}

/** Result of resolving control references against a shared descriptor catalog. */
export type ResolveGameControlsResult =
  | { ok: true; controls: GameControlDescriptor[] }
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
        if (effectiveDefault.length < (minLength ?? 0) || effectiveDefault.length > maxLength) {
          fail(
            "default",
            `length (${effectiveDefault.length}) must stay within ${minLength ?? 0}..${maxLength}`,
          );
        }
        if (pattern !== undefined && !new RegExp(`^(?:${pattern})$`, "u").test(effectiveDefault)) {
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
  const effectiveDefault = override.default !== undefined ? override.default : base.default;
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

/** Applies a single control reference's safe overrides onto its base descriptor. */
function applyControlOverride(
  base: GameControlDescriptor,
  ref: GameControlRef,
  prefix: string,
): { ok: true; control: GameControlDescriptor } | { ok: false; problems: GameControlProblem[] } {
  const problems: GameControlProblem[] = [];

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
        ...(base.requires.capabilities !== undefined
          ? { capabilities: [...base.requires.capabilities] }
          : {}),
      },
      confirmation,
    },
  };
}

/**
 * Resolves a list of control references against a shared descriptor catalog, returning the
 * merged, validated, deterministic list of optional game controls or every problem found.
 */
export function resolveGameControls(
  descriptors: readonly GameControlDescriptor[],
  controls: readonly GameControlRef[],
  context?: ResolveGameControlsContext,
): ResolveGameControlsResult {
  const problems: GameControlProblem[] = [];

  const byId = new Map<string, GameControlDescriptor>();
  for (const [index, descriptor] of descriptors.entries()) {
    const parsed = GameControlDescriptorSchema.safeParse(descriptor);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const suffix = issue.path.length > 0 ? `.${issue.path.join(".")}` : "";
        problems.push({ path: `descriptors[${index}]${suffix}`, message: issue.message });
      }
      continue;
    }
    if (byId.has(parsed.data.id)) {
      problems.push({
        path: `descriptors[${index}].id`,
        message: `duplicate descriptor id \`${parsed.data.id}\`; list each descriptor once`,
      });
      continue;
    }
    byId.set(parsed.data.id, parsed.data);
  }

  if (controls.length > GAME_CONTROL_LIMITS.controls) {
    problems.push({
      path: "controls",
      message: `lists ${controls.length} controls, over the ${GAME_CONTROL_LIMITS.controls} maximum`,
    });
  }

  const seenRefs = new Set<string>();
  const resolved: GameControlDescriptor[] = [];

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

    if (
      context?.runtime !== undefined &&
      base.requires.runtimes !== undefined &&
      !base.requires.runtimes.includes(context.runtime)
    ) {
      problems.push({
        path: `controls[${index}].id`,
        message: `control \`${base.id}\` requires runtime ${base.requires.runtimes.join(" or ")}, not \`${context.runtime}\``,
      });
      continue;
    }
    if (
      context?.console !== undefined &&
      base.requires.console !== undefined &&
      !base.requires.console.includes(context.console)
    ) {
      problems.push({
        path: `controls[${index}].id`,
        message: `control \`${base.id}\` requires console ${base.requires.console.join(" or ")}, not \`${context.console}\``,
      });
      continue;
    }

    const applied = applyControlOverride(base, parsed.data, `controls[${index}]`);
    if (!applied.ok) {
      problems.push(...applied.problems);
      continue;
    }
    resolved.push(applied.control);
  }

  return problems.length > 0 ? { ok: false, problems } : { ok: true, controls: resolved };
}
