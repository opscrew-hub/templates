/**
 * Generation inputs: what a member gives to generate a template's files and plan parts. Never a
 * secret's value: secrets are the template's variables, which the vault fills. An SMTP login's user
 * name is the one exception the inputs carry, for the vault: generation records it nowhere.
 */
import { z } from "zod";
import { CORE_RCON_GAMES } from "./core-rcon-games";
import {
  GAME_RCON_DIALECTS,
  GAME_RCON_TRANSPORTS,
  type GameRconProtocol,
  nativeRconDialect,
} from "./game-consoles";
import { gameQueryFor } from "./game-query";
import { findSecretShapes } from "./secrets";
import { PortSchema, plainTextProblem, SmtpSettingsSchema } from "./smtp";
import {
  defaultLinuxGsmConsole,
  filledFromDomain,
  SettingValueSchema,
  settingValueProblem,
  type Template,
  templateRuntime,
} from "./template";

/** Maximum public TCP/UDP ports allowed on a bare-metal LinuxGSM server (aligned with Core 0.2.16). */
export const MAX_LINUXGSM_PUBLIC_PORTS = 32 as const;

/** Maximum extra allowlisted `apt` packages permitted in `game.linuxgsm.aptPackages` (Core 0.2.16). */
export const MAX_LINUXGSM_APT_PACKAGES = 24 as const;

/** Exact 54-package Debian/Ubuntu `apt` allowlist accepted by Core 0.2.17 (`declared.schema.json`). */
export const LINUXGSM_APT_ALLOWLIST = [
  "cpio",
  "dos2unix",
  "dotnet-runtime-8.0",
  "dotnet-runtime-10.0",
  "lib32tinfo6",
  "lib32z1",
  "libatomic1",
  "libc++1",
  "libc6-dev",
  "libc6:i386",
  "libcurl4",
  "libcurl4-gnutls-dev:i386",
  "libcurl4:i386",
  "libcurl4t64",
  "libcurl4t64:i386",
  "libgcc-s1:i386",
  "libgdiplus",
  "libgpg-error0:i386",
  "libicu74",
  "libidn2-0:i386",
  "libncurses6:i386",
  "libncursesw6",
  "libpulse-dev",
  "libpulse0",
  "libsdl2-2.0-0",
  "libsdl2-2.0-0:i386",
  "libsqlite3-0",
  "libssl3",
  "libssl3:i386",
  "libssl3t64",
  "libssl3t64:i386",
  "libstdc++5:i386",
  "libstdc++6",
  "libstdc++6:i386",
  "libtinfo6",
  "libx11-6:i386",
  "libxext6:i386",
  "libxi6",
  "libxml2-utils",
  "libzstd1",
  "mono-complete",
  "openjdk-17-jre-headless",
  "openjdk-21-jre-headless",
  "openjdk-25-jre",
  "p7zip-full",
  "rng-tools5",
  "speex",
  "speex:i386",
  "unzip",
  "wine64",
  "xvfb",
  "xz-utils",
  "zlib1g",
  "zlib1g:i386",
] as const;

/** One allowlisted Debian/Ubuntu `apt` package for bare-metal LinuxGSM (Core 0.2.17). */
export const LinuxGsmAptPackageSchema = z.enum(LINUXGSM_APT_ALLOWLIST);
export type LinuxGsmAptPackage = z.infer<typeof LinuxGsmAptPackageSchema>;

/**
 * LinuxGSM game shortname, such as `armar`, `mc`, `rust`, `cs2`.
 * Format-checked here; OpsCrew's dashboard and GameSrv validate it against the pinned LinuxGSM `v26.6.0`
 * catalog, and Core `0.2.16` validates the resolved `serverScript` on apply.
 */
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

/**
 * Derives a per-instance `appSlug` from `shortname` and `agent-server-id` (`<shortname>-<id8>`)
 * so two servers of the same game on one host never collide on `/srv/gamesrv/<appSlug>`.
 * Returns `undefined` when `serverId` is absent or lacks 8 alphanumeric characters.
 */
export function deriveLinuxGsmAppSlug(shortname: string, serverId: unknown): string | undefined {
  if (typeof serverId !== "string") return undefined;
  const suffix = serverId
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 8)
    .toLowerCase();
  if (suffix.length < 8) return undefined;
  const base = shortname
    .replaceAll("_", "-")
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 41 - 1 - suffix.length)
    .replace(/-+$/, "");
  const candidate = `${base}-${suffix}`;
  return LinuxGsmAppSlugSchema.safeParse(candidate).success ? candidate : undefined;
}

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

/**
 * The protocols of a public port that may have RCON's number, for `input`'s game: UDP where RCON
 * answers on TCP at the game's own port, both where players reach the console itself.
 */
export function rconSharesPort(input: {
  shortname: string;
  console?: string | undefined;
}): readonly ("tcp" | "udp")[] {
  if (!Object.hasOwn(CORE_RCON_GAMES, input.shortname)) return [];
  // Beside the usual console, only a game with controls over its players has RCON.
  if (input.console !== "rcon" && nativeRconDialect(input.shortname) === undefined) return [];
  const port = CORE_RCON_GAMES[input.shortname]?.port;
  return port === "game" ? ["udp"] : port === "public" ? ["tcp", "udp"] : [];
}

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
    /**
     * RCON's port, which only this server itself reaches: with `console: "rcon"`, or beside the
     * tmux console for a game whose RCON serves approved controls over its players. A game
     * whose RCON shares its own port number (`port: "game"` in the core's list) takes that number,
     * and lists it under `ports` for UDP alone.
     */
    rconPort: LinuxGsmPortNumberSchema.optional(),
    aptPackages: z
      .array(LinuxGsmAptPackageSchema)
      .max(MAX_LINUXGSM_APT_PACKAGES, {
        message: `At most ${MAX_LINUXGSM_APT_PACKAGES} extra OS packages are allowed.`,
      })
      .optional(),
    /** Recorded and hashed here for audit parity with the dashboard's own EULA gate. */
    eulaAccepted: z.boolean().optional(),
  })
  .superRefine((input, ctx) => {
    const seen = new Set<string>();
    const shared = rconSharesPort(input);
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
      if (
        input.rconPort !== undefined &&
        entry.port === input.rconPort &&
        !shared.includes(entry.protocol)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["ports", i, "port"],
          message: `Port ${entry.port} is reserved for loopback-only RCON (127.0.0.1) and cannot be exposed in public ports.`,
        });
      }
    }
    const seenPkgs = new Set<string>();
    for (const [i, pkg] of (input.aptPackages ?? []).entries()) {
      if (seenPkgs.has(pkg)) {
        ctx.addIssue({
          code: "custom",
          path: ["aptPackages", i],
          message: `Duplicate OS package "${pkg}"; list each package once.`,
        });
      } else {
        seenPkgs.add(pkg);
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

/** Names under the mail domain that mail programs look up, each a record of its own. */
const MAILCOW_CLIENT_NAMES = ["autodiscover", "autoconfig"] as const;

/** True for an IANA time zone name as the system's database spells it, such as `Europe/Berlin` or `UTC`. */
export function isTimeZone(name: string): boolean {
  if (!/^[A-Z][A-Za-z_]*(?:\/[A-Za-z0-9_+-]+)*$/.test(name)) return false;
  try {
    const known = new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone;
    return known === name || known.toLowerCase() !== name.toLowerCase();
  } catch {
    return false;
  }
}

/** Structured mailcow generation input (`inputs.mailcow`), matching OpsCrew 0.2.18's `mailServer`. */
export const MailcowInputSchema = z
  .strictObject({
    /** The mail server's own name, under the mail domain, such as `mail.example.com`. */
    hostname: FqdnSchema,
    /** The first mail domain, the part after `@` in its addresses, such as `example.com`. */
    domain: FqdnSchema,
    /** The server's time zone, such as `Europe/Berlin` or `UTC`. */
    timezone: z.string().refine(isTimeZone, {
      message: "must be a time zone's name, such as `Europe/Berlin` or `UTC`",
    }),
  })
  .superRefine(({ hostname, domain }, ctx) => {
    if (!hostname.endsWith(`.${domain}`)) {
      ctx.addIssue({
        code: "custom",
        path: ["hostname"],
        message: `must be a name under the mail domain ${domain}, such as mail.${domain}`,
      });
    } else if (MAILCOW_CLIENT_NAMES.some((name) => hostname === `${name}.${domain}`)) {
      ctx.addIssue({
        code: "custom",
        path: ["hostname"],
        message: `can't be ${hostname}: mail programs look that name up to find the server; use another, such as mail.${domain}`,
      });
    }
  });
export type MailcowInput = z.infer<typeof MailcowInputSchema>;

/** The inputs of one generation, before they are checked against a template. */
export const GenerationInputsSchema = z.strictObject({
  /** The app's domain; settings with `fill: url`, `domain` or `mail-domain` take their value from it. */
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
  /** Dedicated mailcow server configuration (for `runtime: "mailcow"`). */
  mailcow: MailcowInputSchema.optional(),
  /**
   * The owner's own UDP query port, for a game the template says answers a query: used over the
   * template's default, and needed where it has none. It publishes nothing. It must be this
   * server's own: generation can't see another server on the machine, whose count it would read, so
   * a caller that knows the machine's other servers should refuse a port one of them uses.
   */
  queryPort: PortSchema.optional(),
});
export type GenerationInputs = z.infer<typeof GenerationInputsSchema>;

/**
 * {@link GenerationInputsSchema} checked against `template` too, so generation and the API share
 * one check:
 * - every key is one of its settings, every value fits its setting's type, and every required
 *   setting has a value, a default, or a fill and a domain to fill it from;
 * - a query port only for a game the template says answers a query;
 * - SMTP settings only for a template that takes SMTP, a login only for one whose app takes it, and
 *   SMTP settings always for one whose app needs them.
 */
export function inputsSchemaFor(template: Template) {
  const settings = new Map((template.settings ?? []).map((setting) => [setting.key, setting]));
  const runtime = templateRuntime(template);
  const isLinuxGsm = runtime === "linuxgsm";
  const isMailcow = runtime === "mailcow";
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
      if (filledFromDomain(setting, inputs.domain) !== undefined) continue;
      ctx.addIssue({
        code: "custom",
        path: ["settings", setting.key],
        message:
          setting.fill === "dashboard"
            ? "is required: give it the OpsCrew dashboard's https address"
            : setting.fill === "url" || setting.fill === "domain"
              ? "is required: give it a value, or a domain to fill it from"
              : setting.fill === "mail-domain"
                ? "is required: give it the mail domain, or a domain such as mail.example.com to fill it from"
                : "is required: give it a value",
      });
    }
    if (inputs.queryPort !== undefined && !gameQueryFor(template, inputs.linuxgsm?.shortname)) {
      ctx.addIssue({
        code: "custom",
        path: ["queryPort"],
        message:
          "is only for a game this template says answers a player-count query OpsCrew speaks; remove it",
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
    if (!isMailcow && inputs.mailcow !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["mailcow"],
        message: `is only for mailcow templates: ${template.name} doesn't use the mailcow runtime; remove \`mailcow\``,
      });
    }
    if (isMailcow) {
      if (inputs.linuxgsm !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["linuxgsm"],
          message: `is only for bare-metal LinuxGSM templates: ${template.name} uses the mailcow runtime; remove \`linuxgsm\``,
        });
      }
      if (inputs.domain !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["domain"],
          message:
            "is not used for mailcow templates: give `mailcow.hostname` and `mailcow.domain` instead",
        });
      }
      if (inputs.mailcow === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["mailcow"],
          message:
            "is required for mailcow templates: provide `hostname`, `domain`, and `timezone`",
        });
      }
      return;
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
    if (
      lgsm.appSlug === undefined &&
      deriveLinuxGsmAppSlug(lgsm.shortname, inputs.settings["agent-server-id"]) === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["linuxgsm", "appSlug"],
        message:
          "is required when `settings.agent-server-id` is absent so each server instance gets its own `/srv/gamesrv/<appSlug>` directory; provide `appSlug`",
      });
    }
    const consoleMode = lgsm.console ?? defaultLinuxGsmConsole(template);
    if (consoleMode === "rcon" && lgsm.rconPort === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["linuxgsm", "rconPort"],
        message:
          'Console mode "rcon" requires a loopback RCON port (1024–65535): provide `rconPort`, or set `console: "linuxgsm"`.',
      });
    } else if (lgsm.rconPort !== undefined) {
      const dialect = nativeRconDialect(lgsm.shortname);
      const game = Object.hasOwn(CORE_RCON_GAMES, lgsm.shortname)
        ? CORE_RCON_GAMES[lgsm.shortname]
        : undefined;
      const protocol =
        dialect !== undefined
          ? GAME_RCON_DIALECTS[dialect].protocol
          : (game?.protocol as GameRconProtocol | undefined);
      // A TCP port may have the query's number: only RCON over UDP clashes with it. A console on the
      // public port answers beside the query there.
      const clashes =
        lgsm.rconPort === inputs.queryPort &&
        (game?.port ?? "own") === "own" &&
        protocol !== undefined &&
        GAME_RCON_TRANSPORTS[protocol] === "udp";
      const problem =
        consoleMode === "linuxgsm" && dialect === undefined
          ? "is only for a game whose players OpsCrew has controls over: they use its RCON beside this console; remove `rconPort`."
          : clashes
            ? "is the query port too; give RCON a port of its own."
            : undefined;
      if (problem !== undefined) {
        ctx.addIssue({ code: "custom", path: ["linuxgsm", "rconPort"], message: problem });
      }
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
