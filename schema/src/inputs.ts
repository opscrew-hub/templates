/**
 * Generation inputs: what a member gives to generate a template's files and plan parts. Never a
 * secret's value: secrets are the template's variables, which the vault fills. An SMTP login's user
 * name is the one exception the inputs carry, for the vault: generation records it nowhere.
 */
import { z } from "zod";
import { findSecretShapes } from "./secrets";
import { plainTextProblem, SmtpSettingsSchema } from "./smtp";
import {
  SettingValueSchema,
  settingValueProblem,
  type Template,
  templateRuntime,
} from "./template";

/** Maximum public TCP/UDP ports allowed on a bare-metal LinuxGSM server (aligned with Core 0.2.16). */
export const MAX_LINUXGSM_PUBLIC_PORTS = 32 as const;

/** LinuxGSM game shortname, such as `armar`, `mc`, `rust`, `cs2`. */
export const LinuxGsmShortnameSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/, {
  message:
    "LinuxGSM shortname must start with a lower-case letter and contain 1–32 lower-case letters, digits, hyphens, or underscores.",
});
export type LinuxGsmShortname = z.infer<typeof LinuxGsmShortnameSchema>;

/** Per-app slug scoping bare-metal LinuxGSM storage (`/srv/gamesrv/<appSlug>`) and Unix user. */
export const LinuxGsmAppSlugSchema = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/, {
  message:
    "App slug must start with a lower-case letter and contain 1–41 lower-case letters, digits, or hyphens.",
});
export type LinuxGsmAppSlug = z.infer<typeof LinuxGsmAppSlugSchema>;

/** Port purposes that must never be exposed in public ports (loopback-only or client-local). */
const FORBIDDEN_PUBLIC_PORT_PURPOSE = /\b(?:rcon|telnet|shutdown|client|localhost|loopback)\b/i;

/** Non-privileged TCP/UDP port number (1024–65535; never SSH 22 or privileged ports < 1024). */
export const LinuxGsmPortNumberSchema = z.number().superRefine((port, ctx) => {
  if (!Number.isInteger(port)) {
    ctx.addIssue({
      code: "custom",
      message: "Port must be a whole number between 1024 and 65535.",
    });
    return;
  }
  if (port === 22) {
    ctx.addIssue({
      code: "custom",
      message:
        "Port 22 is reserved for host SSH administration and cannot be opened as a game port.",
    });
    return;
  }
  if (port < 1024) {
    ctx.addIssue({
      code: "custom",
      message: `Privileged port ${port} (below 1024) is not allowed; choose a port between 1024 and 65535.`,
    });
    return;
  }
  if (port > 65535) {
    ctx.addIssue({
      code: "custom",
      message: `Port ${port} is out of range; choose a port between 1024 and 65535.`,
    });
  }
});

/** One public TCP/UDP port entry for a bare-metal LinuxGSM generation. */
export const LinuxGsmPortInputSchema = z.strictObject({
  port: LinuxGsmPortNumberSchema,
  protocol: z.enum(["tcp", "udp"]),
  purpose: z
    .string()
    .trim()
    .min(1, { message: "Port purpose must be 1–120 characters." })
    .max(120, { message: "Port purpose must be 1–120 characters." })
    .superRefine((purpose, ctx) => {
      const textProblem = plainTextProblem(purpose);
      if (textProblem !== undefined) {
        ctx.addIssue({ code: "custom", message: textProblem });
        return;
      }
      if (findSecretShapes(purpose).length > 0) {
        ctx.addIssue({
          code: "custom",
          message: "Port purpose must not contain a secret-shaped value.",
        });
        return;
      }
      if (FORBIDDEN_PUBLIC_PORT_PURPOSE.test(purpose)) {
        ctx.addIssue({
          code: "custom",
          message: `Port purpose "${purpose}" looks like an RCON, telnet, shutdown, or client-local port, which cannot be exposed in public ports.`,
        });
      }
    }),
});
export type LinuxGsmPortInput = z.infer<typeof LinuxGsmPortInputSchema>;

/** Bare-metal LinuxGSM console mode (`"linuxgsm"` tmux or loopback-only `"rcon"`). */
export const LinuxGsmConsoleModeSchema = z
  .string()
  .superRefine((value, ctx) => {
    if (value === "attach") {
      ctx.addIssue({
        code: "custom",
        message:
          'Console mode "attach" is for Docker containers only; bare-metal LinuxGSM supports "linuxgsm" (direct tmux) or "rcon" (loopback-only).',
      });
    } else if (value !== "linuxgsm" && value !== "rcon") {
      ctx.addIssue({
        code: "custom",
        message: 'Console mode must be "linuxgsm" (direct tmux) or "rcon" (loopback-only).',
      });
    }
  })
  .transform((value) => value as "linuxgsm" | "rcon");

/** Structured bare-metal LinuxGSM generation input (`inputs.linuxgsm`). */
export const LinuxGsmInputSchema = z
  .strictObject({
    shortname: LinuxGsmShortnameSchema,
    appSlug: LinuxGsmAppSlugSchema.optional(),
    ports: z
      .array(LinuxGsmPortInputSchema)
      .min(1, { message: "Add at least one public TCP or UDP port (1024–65535)." })
      .max(MAX_LINUXGSM_PUBLIC_PORTS, {
        message: `At most ${MAX_LINUXGSM_PUBLIC_PORTS} public ports are allowed per server.`,
      }),
    memoryMb: z
      .number()
      .int({ message: "Memory limit must be a whole number between 256 and 262144 MB." })
      .min(256, { message: "Memory limit must be a whole number between 256 and 262144 MB." })
      .max(262_144, { message: "Memory limit must be a whole number between 256 and 262144 MB." })
      .optional(),
    cpuQuotaPercent: z
      .number()
      .int({ message: "CPU quota must be a whole percentage between 10 and 6400." })
      .min(10, { message: "CPU quota must be a whole percentage between 10 and 6400." })
      .max(6400, { message: "CPU quota must be a whole percentage between 10 and 6400." })
      .optional(),
    console: LinuxGsmConsoleModeSchema.optional(),
    rconPort: LinuxGsmPortNumberSchema.optional(),
    eulaAccepted: z.boolean().optional(),
  })
  .superRefine((input, ctx) => {
    const seen = new Set<string>();
    for (const [i, entry] of input.ports.entries()) {
      const key = `${entry.protocol}:${entry.port}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["ports", i, "port"],
          message: `Duplicate public port ${entry.port}/${entry.protocol}; list each port/protocol pair once.`,
        });
      } else {
        seen.add(key);
      }
      if (input.rconPort !== undefined && entry.port === input.rconPort) {
        ctx.addIssue({
          code: "custom",
          path: ["ports", i, "port"],
          message: `Port ${entry.port} is reserved for loopback-only RCON (127.0.0.1) and cannot be exposed in public ports.`,
        });
      }
    }
  });
export type LinuxGsmInput = z.infer<typeof LinuxGsmInputSchema>;

/** A lower-case domain name such as `app.example.com` (the core's `FqdnSchema`). */
const FqdnSchema = z
  .string()
  .regex(
    /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/,
    { message: "must be a lower-case domain name such as `app.example.com`" },
  );

/** The inputs of one generation, before they are checked against a template. */
export const GenerationInputsSchema = z.strictObject({
  /** The app's domain; settings with `fill` take their value from it. */
  domain: FqdnSchema.optional(),
  /** Setting values by the template's setting keys. */
  settings: z.record(
    z
      .string()
      .regex(/^[a-z][a-z0-9-]*$/, { message: "must be one of this template's setting keys" }),
    SettingValueSchema,
  ),
  /** The SMTP server the app sends through, for a template that takes SMTP. */
  smtp: SmtpSettingsSchema.optional(),
  /** Bare-metal LinuxGSM game selection and port configuration (for `runtime: "linuxgsm"`). */
  linuxgsm: LinuxGsmInputSchema.optional(),
});
export type GenerationInputs = z.infer<typeof GenerationInputsSchema>;

/**
 * {@link GenerationInputsSchema} checked against `template` too, so generation and the API share
 * one check:
 * - every key is one of its settings, every value fits its setting's type, and every required
 *   setting has a value, a default, or a fill and a domain to fill it from;
 * - SMTP settings only for a template that takes SMTP, a login only for one whose app takes it, and
 *   SMTP settings always for one whose app needs them.
 */
export function inputsSchemaFor(template: Template) {
  const settings = new Map((template.settings ?? []).map((setting) => [setting.key, setting]));
  const isLinuxGsm = templateRuntime(template) === "linuxgsm";
  return GenerationInputsSchema.superRefine((inputs, ctx) => {
    for (const [key, value] of Object.entries(inputs.settings)) {
      const setting = settings.get(key);
      const message =
        setting === undefined
          ? "is not one of this template's settings; remove it"
          : settingValueProblem(setting, value);
      if (message !== undefined) ctx.addIssue({ code: "custom", path: ["settings", key], message });
    }
    for (const setting of settings.values()) {
      if (!setting.required || Object.hasOwn(inputs.settings, setting.key)) continue;
      if (setting.default !== undefined) continue;
      if (setting.fill !== undefined && inputs.domain !== undefined) continue;
      ctx.addIssue({
        code: "custom",
        path: ["settings", setting.key],
        message:
          setting.fill === undefined
            ? "is required: give it a value"
            : "is required: give it a value, or a domain to fill it from",
      });
    }
    const smtp = template.smtp;
    if (smtp === undefined && inputs.smtp !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["smtp"],
        message: `is not taken: ${template.name}'s app sends no mail through SMTP; remove it`,
      });
    } else if (smtp?.need === "required" && inputs.smtp === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["smtp"],
        message: `is required: ${template.name} can't run without an SMTP server to send mail through; give its host, port, TLS mode and sender address`,
      });
    } else if (smtp?.env.username === undefined && inputs.smtp?.login !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["smtp", "login"],
        message: `is not taken: ${template.name}'s app takes no SMTP login; remove it`,
      });
    }
    if (!isLinuxGsm) {
      if (inputs.linuxgsm !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["linuxgsm"],
          message: `is only for bare-metal LinuxGSM templates: ${template.name} uses Docker; remove \`linuxgsm\``,
        });
      }
      return;
    }
    if (inputs.linuxgsm === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["linuxgsm"],
        message:
          template.picker === "linuxgsm"
            ? "is required: pick a LinuxGSM game (`shortname`) and its public ports"
            : "is required for bare-metal LinuxGSM templates: provide `shortname` and public ports",
      });
      return;
    }
    const lgsm = inputs.linuxgsm;
    if ((lgsm.console ?? "linuxgsm") === "rcon" && lgsm.rconPort === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["linuxgsm", "rconPort"],
        message:
          'Console mode "rcon" requires a loopback RCON port (1024–65535); provide `rconPort`.',
      });
    }
    const effectiveMemoryMb = lgsm.memoryMb ?? template.resources.memoryMb.recommended;
    if (effectiveMemoryMb < template.resources.memoryMb.minimum) {
      ctx.addIssue({
        code: "custom",
        path: ["linuxgsm", "memoryMb"],
        message: `${template.name} requires at least ${template.resources.memoryMb.minimum} MB of memory; requested ${effectiveMemoryMb} MB.`,
      });
    }
  });
}
