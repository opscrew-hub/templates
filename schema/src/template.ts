/**
 * The template schema: one product's `templates/<id>/template.yaml`. Each field's TSDoc is the
 * schema's reference. Rules copied from the core's plan schema (OpsCrew 0.2.13,
 * `packages/plan-schema/src/enums.ts` and `components.ts`) say so; generation maps the template onto
 * the core's `opscrew/plan.yaml` with them.
 */
import { z } from "zod";
import { CORE_RCON_DIALECTS } from "./core-rcon-dialects";
import { type GameRconDialect, nativeRconDialect } from "./game-consoles";
import {
  checkControlPrerequisites,
  type ResolveGameControlsContext,
  TemplateGameControlsSchema,
} from "./game-controls";
import { GameQueryFactSchema, GameQueryFactsSchema } from "./game-query";
import { isCredentialName } from "./secrets";
import {
  EnvVarNameSchema,
  PlainTextSchema,
  PortSchema,
  plainTextProblem,
  SmtpUseSchema,
} from "./smtp";

/** From the copy itself: `game-consoles.ts` imports this file, and may load after it. */
const DIALECT_IDS = Object.keys(CORE_RCON_DIALECTS) as [GameRconDialect, ...GameRconDialect[]];

/**
 * The protocols besides Source RCON in which the core (0.2.18) sends a LinuxGSM image's console
 * commands in Docker (`game.rcon.commands`): Rust's, 7 Days to Die's and FiveM's.
 */
export const DOCKER_COMMAND_RCON_PROTOCOLS = ["webrcon", "telnet", "fivem"] as const;

/** The schema version `catalog.yaml` declares. A catalog of another version is refused whole. */
export const TEMPLATE_SCHEMA_VERSION = 1;

/** `catalog.yaml`, at the catalog's root. */
export const CatalogFileSchema = z.strictObject({
  /** The template schema version the catalog is written for. */
  schemaVersion: z.literal(TEMPLATE_SCHEMA_VERSION),
});
export type CatalogFile = z.infer<typeof CatalogFileSchema>;

/**
 * Lifecycle actions every template may list: the core's existing commands. `deploy` provisions,
 * `upgrade` provisions with a new pin.
 */
export const SHARED_ACTIONS = [
  "deploy",
  "upgrade",
  "rollback",
  "logs",
  "restore",
  "destroy",
] as const;

/**
 * How a starter file names one of the template's images: `{{image:<name>}}`, which generation
 * replaces with `<repository>@<digest>`. The only `{{` a starter file may hold. Not global, so
 * `test()` keeps no state; {@link IMAGE_PLACEHOLDERS} finds or replaces every one.
 */
export const IMAGE_PLACEHOLDER = /\{\{image:([a-z][a-z0-9-]*)\}\}/;

/** {@link IMAGE_PLACEHOLDER}, global: for `matchAll` and `replace` over a whole file. */
export const IMAGE_PLACEHOLDERS = new RegExp(IMAGE_PLACEHOLDER.source, "g");

/** A lower-case name: an image's, an extension's, a setting's key, a worker's (the core's rule). */
const NAME = /^[a-z][a-z0-9-]*$/;
const NAME_MESSAGE = "must start with a lower-case letter and hold only letters, digits or hyphens";
const NameSchema = z.string().regex(NAME, { message: NAME_MESSAGE });

/** An extension's action: `<extension id>.<action>`. */
const EXTENSION_ACTION = /^([a-z][a-z0-9-]*)\.[a-z][a-z0-9-]*$/;

/** The largest an extension's block may be, as JSON. */
const EXTENSION_BLOCK_BYTES = 8 * 1024;

/** Compose names OpsCrew gives its own containers (the core's `RESERVED_NAMES`). */
const RESERVED_NAMES: ReadonlySet<string> = new Set([
  "app",
  "release",
  "cron",
  "proxy",
  "caddy",
  "sysctl",
  "stamp",
]);

/** A worker's name: its Compose service, never one of OpsCrew's own (the core's `ComponentNameSchema`). */
const ComponentNameSchema = NameSchema.refine((name) => !RESERVED_NAMES.has(name), {
  message: `is a name OpsCrew uses itself (${[...RESERVED_NAMES].join(", ")}); choose another`,
});

/** One shell command on a single line (the core's `CommandLineSchema`). */
const CommandLineSchema = z.string().regex(/^[^\r\n\0]*\S[^\r\n\0]*$/, {
  message: "must be one shell command on a single line",
});

/** A URL path starting with `/` (the core's `UrlPathSchema`). */
const UrlPathSchema = z
  .string()
  .regex(/^\/\S*$/, { message: "must start with `/`, for example `/health`" });

/** A container's memory in MB (the core's `MemoryMbSchema`). */
const MemoryMbSchema = z.int().positive();

/**
 * One line of 1 to `max` characters, trimmed first: a port's or a folder's purpose (the core's,
 * 0.2.15).
 */
const SingleLineSchema = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n\0]*$/, { message: "must be a single line" });

/** The most public ports, kept folders and companions one app has (the core's, 0.2.15). */
const MAX_PUBLIC_PORTS = 32;
const MAX_STORAGE_FOLDERS = 16;
const MAX_COMPANIONS = 24;

/** The most arguments a companion's command has, and the longest one (the core's, 0.2.15). */
const MAX_COMMAND_ARGUMENTS = 64;
const MAX_COMMAND_ARGUMENT_LENGTH = 512;

/**
 * A companion's user and group as `uid:gid`, neither of them root (0). The core also takes a user
 * alone and root; a template gives both numbers, so its kept folders' owner is plain to read.
 */
const CompanionUserSchema = z.string().regex(/^[1-9]\d{0,8}:[1-9]\d{0,8}$/, {
  message: "must be a numeric user and group, neither of them root (0), such as `999:999`",
});

/**
 * One argument of a companion's command: 1 to 512 characters, none of them a control character.
 * The core refuses only NUL; a line break, a tab or an escape has no place in a template's
 * argument either.
 */
const CommandArgumentSchema = z
  .string()
  .min(1, { message: "is empty: give each argument at least one character" })
  .max(MAX_COMMAND_ARGUMENT_LENGTH, {
    message: `is over ${MAX_COMMAND_ARGUMENT_LENGTH} characters, the core's longest argument`,
  })
  .regex(/^\P{Cc}*$/u, {
    message: "holds a control character (such as a line break or a tab): use printable text only",
  });

/**
 * Linux capabilities a template may add back to the app's container after the core's
 * `cap_drop: [ALL]` (the core's `COMPANION_CAP_ALLOWLIST`, 0.2.15): never SYS_ADMIN, NET_ADMIN or
 * ALL.
 */
export const CAP_ADD_ALLOWLIST = [
  "CHOWN",
  "SETUID",
  "SETGID",
  "DAC_OVERRIDE",
  "NET_BIND_SERVICE",
  "FOWNER",
  "FSETID",
  "KILL",
] as const;

/** 1 to 8 of {@link CAP_ADD_ALLOWLIST}, each once (the core's `CapAddSchema`, 0.2.15). */
const CapAddSchema = z
  .array(z.enum(CAP_ADD_ALLOWLIST))
  .min(1, { message: "must list at least one capability, or omit capAdd" })
  .max(CAP_ADD_ALLOWLIST.length)
  .superRefine((caps, ctx) => {
    for (const [i, cap] of caps.entries()) {
      if (caps.indexOf(cap) !== i) {
        ctx.addIssue({
          code: "custom",
          path: [i],
          message: `duplicate capability "${cap}"; list each capability once`,
        });
      }
    }
  });

/** Where a template can be deployed: a server, or a Portainer the member runs. */
const TemplateTargetSchema = z.enum(["server", "portainer"]);
export type TemplateTarget = z.infer<typeof TemplateTargetSchema>;

/** How a template runs: Docker containers (`"docker"`, default), bare-metal LinuxGSM (`"linuxgsm"`), or mailcow's own installer (`"mailcow"`). */
export const TemplateRuntimeSchema = z.enum(["docker", "linuxgsm", "mailcow"]);
export type TemplateRuntime = z.infer<typeof TemplateRuntimeSchema>;

/** Interactive picker embedded inside the dashboard deploy flow (`"linuxgsm"`). */
export const TemplatePickerSchema = z.enum(["linuxgsm"]);
export type TemplatePicker = z.infer<typeof TemplatePickerSchema>;

/** Returns the effective runtime of `template` (`"docker"` when omitted). */
export function templateRuntime(template: { runtime?: TemplateRuntime }): TemplateRuntime {
  return template.runtime ?? "docker";
}

/**
 * Derives the typed {@link ResolveGameControlsContext} from a template's validated `runtime` and
 * `game` fields alone (never from untyped `extensions`). Used consistently by `TemplateSchema`,
 * `validateCatalog`, and `scripts/games/generate.ts`.
 */
export function gameControlContextFor(
  template: {
    readonly runtime?: TemplateRuntime;
    readonly game?: {
      readonly console: "attach" | "linuxgsm" | "rcon";
      readonly rcon?: {
        readonly port: number;
        readonly passwordVar: string;
        readonly commands?: true;
      };
    };
  },
  /**
   * One server on bare metal, whose game and RCON port are its own (`inputs.linuxgsm`), not the
   * template's.
   */
  server?: {
    readonly shortname: string;
    readonly console?: "linuxgsm" | "rcon";
    readonly rconPort?: number;
  },
): ResolveGameControlsContext {
  const runtime = templateRuntime(template) === "linuxgsm" ? "linuxgsm" : "docker";
  if (runtime === "linuxgsm" && server !== undefined) {
    const consoleMode = server.console ?? defaultLinuxGsmConsole(template);
    // Beside the tmux console, only a dialect's RCON is there, for its controls.
    const usesRcon = consoleMode === "rcon" || nativeRconDialect(server.shortname) !== undefined;
    return {
      runtime,
      console: consoleMode,
      hasRcon: usesRcon && server.rconPort !== undefined,
    };
  }
  const consoleMode = template.game?.console ?? (runtime === "docker" ? "attach" : "linuxgsm");
  // `rcon.commands` beside LinuxGSM's console is for commands alone, never for a control.
  const hasRcon = consoleMode === "rcon" && template.game?.rcon !== undefined;
  return { runtime, console: consoleMode, hasRcon };
}

/** Default bare-metal LinuxGSM console mode from `template.game?.console` (`"linuxgsm"` unless `"rcon"`). */
export function defaultLinuxGsmConsole(template: {
  game?: { console: "linuxgsm" | "attach" | "rcon" };
}): "linuxgsm" | "rcon" {
  return template.game?.console === "rcon" ? "rcon" : "linuxgsm";
}

/**
 * Whether the core keeps `app.capAdd` on each target (0.2.15): it runs the app's container on a
 * server and in a Portainer stack, and leaves the field out on serverless, hosting and
 * managed-cloud targets, which run no container of the app. A new target must say which it is;
 * the schema refuses `app.capAdd` on a template that lists one that leaves it out, since the app
 * would start there without the capabilities it needs.
 */
export const CAP_ADD_KEPT_ON: Readonly<Record<TemplateTarget, boolean>> = {
  server: true,
  portainer: true,
};

/** Ports the core keeps for itself: SSH, and the edge's HTTP and HTTPS (0.2.15). */
const RESERVED_PORTS: ReadonlySet<string> = new Set(["22/tcp", "80/tcp", "443/tcp", "443/udp"]);

/**
 * Folders a companion may not mount a kept folder over (the core's `AbsContainerPathSchema`,
 * 0.2.15): its letters, `/etc` itself, and the system and Docker socket paths with what is in them.
 */
const COMPANION_MOUNT = /^\/[A-Za-z0-9._/-]+$/;
const MAX_MOUNT_LENGTH = 240;

/** Kinds that run in a mode, which the core also names their container after. */
const MODE_KINDS: ReadonlySet<string> = new Set(["valkey", "redis", "dragonfly"]);

/**
 * The container name the core gives a backing service (its `defaultServiceName`, 0.2.17): `db` for
 * Postgres, the mode for Valkey, Redis and Dragonfly, else the kind.
 */
function serviceName(service: { kind: string; options?: { mode?: string } }): string {
  return service.kind === "postgres" ? "db" : (service.options?.mode ?? service.kind);
}

const BLOCKED_MOUNTS = ["/proc", "/sys", "/dev", "/var/run", "/run/docker.sock"];

/** Whether folder `a` is `b` or inside it, or `b` inside `a`. */
function nested(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/** Backing services OpsCrew runs next to the app (the core's `SelfHostedServiceKindSchema`). */
const SelfHostedServiceKindSchema = z.enum([
  "postgres",
  "mysql",
  "mariadb",
  "mongodb",
  "rabbitmq",
  "nats",
  "kafka",
  "redpanda",
  "garage",
  "opensearch",
  "elasticsearch",
  "meilisearch",
  "typesense",
  "clickhouse",
  "neo4j",
  "valkey",
  "redis",
  "dragonfly",
]);

/**
 * The PostgreSQL extensions the core installs before the release command (its `POSTGRES_EXTENSIONS`,
 * 0.2.14): `vector` runs the pgvector image, the four of PostGIS its own, which is amd64 only.
 */
export const POSTGRES_EXTENSIONS = [
  "vector",
  "postgis",
  "postgis_topology",
  "postgis_raster",
  "postgis_sfcgal",
  "pgcrypto",
  "uuid-ossp",
  "pg_trgm",
  "citext",
  "hstore",
  "unaccent",
  "fuzzystrmatch",
  "btree_gin",
  "btree_gist",
  "ltree",
  "intarray",
  "cube",
  "earthdistance",
  "tablefunc",
  "isn",
  "lo",
  "bloom",
] as const;

const PostgresExtensionSchema = z.enum(POSTGRES_EXTENSIONS, {
  error: `isn't an extension OpsCrew installs; use one of ${POSTGRES_EXTENSIONS.join(", ")}`,
});

/** The core's rules for a list of extensions, which only its zod checks. */
const PostgresExtensionsSchema = z
  .array(PostgresExtensionSchema)
  .min(1, { message: "is empty: name at least one extension, or leave `options` out" })
  .refine((names) => new Set(names).size === names.length, {
    message: "names an extension twice; name each once",
  })
  .refine(
    (names) => !(names.includes("vector") && names.some((name) => name.startsWith("postgis"))),
    {
      message: "has both `vector` and PostGIS, which no image of the core carries together",
    },
  );

/**
 * The core's pattern for the app image's working folder (`app.build.workdir`, 0.2.13): absolute,
 * `/` alone or parts joined by single slashes with no trailing one, and no whitespace, `\` or `$`.
 */
const CORE_WORKDIR = /^\/(?:[^/\s\\$]+(?:\/[^/\s\\$]+)*)?$/;

/** An absolute path inside the container, such as `/var/www/html`: the core's rule, and no `.` or `..`. */
const ContainerPathSchema = z
  .string()
  .refine(
    (path) =>
      CORE_WORKDIR.test(path) && !path.split("/").some((part) => part === "." || part === ".."),
    {
      message:
        "must be an absolute path in the container such as `/var/www/html`: parts joined by single `/`, no `/` at the end, and no spaces, backslashes, `$`, `.` or `..`",
    },
  );

/**
 * `path` relative to `workdir`, both absolute folders in the container: the folder the core's plan
 * names relative to the app (`storage.files.dir`). Undefined when `path` isn't inside `workdir`
 * (`workdir` itself included).
 */
export function relativeToWorkdir(workdir: string, path: string): string | undefined {
  const parts = (folder: string) => folder.split("/").filter((part) => part !== "");
  const base = parts(workdir);
  const inner = parts(path);
  if (inner.length <= base.length || base.some((part, i) => inner[i] !== part)) return undefined;
  return inner.slice(base.length).join("/");
}

/** A page on the web, over HTTPS. */
const HttpsUrlSchema = z.url({ protocol: /^https$/, message: "must be an https:// address" });

/** A repository path component, as Docker allows it. */
const REPOSITORY_PART = "[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*";

/** One image, pinned by its digest. */
const ImageSchema = z.strictObject({
  /** The image's repository, with its registry, such as `docker.io/library/wordpress`. */
  repository: z
    .string()
    .regex(
      new RegExp(`^(?:[a-z0-9.-]+(?::[0-9]+)?/)?${REPOSITORY_PART}(?:/${REPOSITORY_PART})*$`),
      {
        message: "must be an image repository such as `docker.io/library/wordpress`, without a tag",
      },
    ),
  /** The tag the digest was read from, such as `6.8.3-apache`: for people; the digest is what runs. */
  tag: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/, {
    message: "must be an image tag such as `6.8.3-apache`",
  }),
  /** The digest that pins it: a multi-architecture image's index digest, so arm64 and amd64 both run it. */
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/, {
    message: "must be `sha256:` and 64 lower-case hex digits",
  }),
});

/** What a setting's value is. */
const SettingTypeSchema = z.enum(["string", "number", "boolean", "email", "hostname", "enum"]);

/** A setting's value as a member gives it, or its default; text is one line of at most 4096 characters. */
export const SettingValueSchema = z
  .union([z.string(), z.number(), z.boolean()])
  .superRefine((value, ctx) => {
    const problem = typeof value === "string" ? plainTextProblem(value) : undefined;
    if (problem !== undefined) ctx.addIssue({ code: "custom", message: problem });
  });
export type SettingValue = z.infer<typeof SettingValueSchema>;

const EMAIL = z.email();
const HOSTNAME = z.hostname();

/** The setting types each `fill` suits. */
const FILL_TYPES = {
  url: ["string"],
  domain: ["string", "hostname"],
  "mail-domain": ["string", "hostname"],
  dashboard: ["string"],
  email: ["email"],
  name: ["string"],
  "first-name": ["string"],
  "last-name": ["string"],
  timezone: ["string"],
  language: ["string"],
} satisfies Record<string, z.infer<typeof SettingTypeSchema>[]>;

/** What a setting is filled with when the member gives no value. */
const FillSchema = z.enum(Object.keys(FILL_TYPES) as [Fill, ...Fill[]]);
type Fill = keyof typeof FILL_TYPES;

/** The mail domain of a mail server at `mail.`, `mx.` or `smtp.` and it; undefined for another name. */
const mailDomain = (domain: string) => /^(?:mail|mx|smtp)\.(.+\..+)$/.exec(domain)?.[1];

/** What `domain` fills a setting with, or undefined when it doesn't fill it. */
export function filledFromDomain(
  { fill }: { fill?: Fill | undefined },
  domain: string | undefined,
): string | undefined {
  if (domain === undefined) return undefined;
  if (fill === "url") return `https://${domain}`;
  if (fill === "domain") return domain;
  return fill === "mail-domain" ? mailDomain(domain) : undefined;
}

/** Why `value` doesn't fit `setting`'s type, or undefined when it fits. */
export function settingValueProblem(
  setting: { type: z.infer<typeof SettingTypeSchema>; values?: readonly string[] | undefined },
  value: SettingValue,
): string | undefined {
  switch (setting.type) {
    case "string":
      return typeof value === "string" ? undefined : "must be text";
    case "number":
      return typeof value === "number" ? undefined : "must be a number";
    case "boolean":
      return typeof value === "boolean" ? undefined : "must be true or false";
    case "email":
      return EMAIL.safeParse(value).success
        ? undefined
        : "must be an email address such as `admin@example.com`";
    case "hostname":
      return HOSTNAME.safeParse(value).success
        ? undefined
        : "must be a host name such as `cdn.example.com`";
    case "enum":
      return typeof value === "string" && setting.values?.includes(value)
        ? undefined
        : `must be one of: ${setting.values?.join(", ")}`;
  }
}

/** A dashboard module's id: 2 to 31 lower-case letters, digits or hyphens, starting with a letter. */
const ModuleIdSchema = z.string().regex(/^[a-z][a-z0-9-]{1,30}$/, {
  message:
    "must be a dashboard module's id: 2 to 31 lower-case letters, digits or hyphens, starting with a letter",
});

const LANGUAGE_TAG = "must be a language's web tag, such as `de` or `pt-BR`";

/** A port of a container that OpsCrew opens to the internet. */
const PublicPortShape = {
  /** The port number. */
  port: PortSchema,
  /** Its protocol. */
  protocol: z.enum(["tcp", "udp"]),
  /** What it is for, such as `SMTP submission`: one line of at most 120 characters. */
  purpose: SingleLineSchema(120),
};

/** The public port a `boolean` setting opens while it is on ({@link withOpenedPorts}). */
const OpenedPortSchema = z.strictObject({
  ...PublicPortShape,
  /**
   * Whose container listens on it: `app` (the default) or one of `companions`. Unlike in `ports`, it
   * may be the app's web port, for programs that can't go through the edge: they then reach the app
   * without the edge's TLS and login, which `risk` has to say.
   */
  image: NameSchema.optional(),
  /** Who needs it, which the form always shows: one sentence of at most 160 characters. */
  about: SingleLineSchema(160),
  /**
   * What it risks and costs, which the form shows while it is on: one line of at most 400
   * characters. The form itself says which port opens and where OpsCrew can't open one.
   */
  risk: SingleLineSchema(400),
  /**
   * What to enter in the program that connects, in its form's order: 1 to 8 names and values, one
   * line each. The dashboard shows them after the app's address and this port. For a password, name
   * the variable the vault keeps it in, never a value.
   */
  connect: z
    .array(z.strictObject({ label: SingleLineSchema(60), value: SingleLineSchema(200) }))
    .min(1)
    .max(8),
});

/** A value the member gives at generation, which the app reads from a variable. Never a secret. */
const SettingSchema = z
  .strictObject({
    /** The key generation inputs name it by, such as `site-title`. */
    key: NameSchema,
    /** What the dashboard calls it. */
    label: z.string().min(1),
    /** The variable the app reads it from. Only a setting with `opens` may do without. */
    env: EnvVarNameSchema.optional(),
    /** What its value is. */
    type: SettingTypeSchema,
    /** The values an `enum` setting takes; only for `enum`. */
    values: z.array(PlainTextSchema.min(1)).min(1).optional(),
    /** The value when the member gives none; it must fit the type. */
    default: SettingValueSchema.optional(),
    /**
     * Filled from the inputs' domain when the member gives no value: `url` as `https://<domain>`,
     * only on a `string` setting; `domain` as it is, on a `string` or `hostname` setting;
     * `mail-domain` as the mail domain of a mail server's name, `example.com` for
     * `mail.example.com` (or `mx.` or `smtp.`), and not at all from another name. That can be wrong
     * (`eu.example.com` for `smtp.eu.example.com`), so a form always shows the `mail-domain` value
     * and lets the member change it.
     *
     * `dashboard` says the value is the OpsCrew dashboard's own https address, such as
     * `https://dashboard.example.com`, only on a `string` setting: the dashboard fills it and never
     * asks for it. With `module`, it is that module's address there.
     *
     * The others are what the dashboard knows of the member, which its form starts from and they may
     * change: `email`, only on an `email` setting; and on a `string` setting `name`, `first-name`,
     * `last-name`, `timezone` and `language` (one of `languages`). A `timezone` is today's name in
     * the IANA database, as `Europe/Berlin`: an old one a browser may still report, such as
     * `Asia/Calcutta`, is turned into today's (`Asia/Kolkata`) before it fills anything, since an
     * app's image may not have the old one. The setting's `default` stands where the dashboard
     * doesn't know the value.
     *
     * Without a dashboard, as in this repository's checks, the inputs or the `default` give all but
     * those from the domain.
     */
    fill: FillSchema.optional(),
    /** The dashboard module whose address `fill: dashboard` gives, such as `gamesrv`. */
    module: ModuleIdSchema.optional(),
    /**
     * With `fill: language`: the languages the app has, each by its web tag (`de`, `pt-BR`) with the
     * value the app takes for it (`deu`). A member's language is looked up by its exact tag, then by
     * the tag without its region (`de` for `de-AT`); one that is in neither way here fills nothing,
     * so the `default` stands, which is one of these values.
     */
    languages: z
      .record(
        z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/, { message: LANGUAGE_TAG }),
        PlainTextSchema.min(1),
        { error: (issue) => (issue.code === "invalid_key" ? LANGUAGE_TAG : undefined) },
      )
      .refine((languages) => Object.keys(languages).length > 0, {
        message: "must have at least one language",
      })
      .optional(),
    /**
     * Only on a `boolean` setting whose default is `false`: a public port that opens while the member
     * has it on, for a port most members don't need. Off, the template generates what it would
     * without it, but for the setting's own `env`.
     */
    opens: OpenedPortSchema.optional(),
    /** Few members change it: the form keeps it behind "More settings". */
    advanced: z.literal(true).optional(),
    /** Whether generation needs a value: given, the default, or filled. */
    required: z.boolean(),
  })
  .superRefine((setting, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (setting.env === undefined && setting.opens === undefined) {
      issue("env", "is missing: name the variable the app reads the value from");
    }
    if (setting.opens !== undefined && (setting.type !== "boolean" || setting.default !== false)) {
      issue(
        "opens",
        "is only for a `boolean` setting with `default: false`: the port stays closed until the member turns it on",
      );
    }
    for (const field of ["key", "env"] as const) {
      if (isCredentialName(setting[field] ?? "")) {
        issue(
          field,
          "looks like a credential: declare it under `secrets`, which the vault fills, instead of `settings`",
        );
      }
    }
    if ((setting.type === "enum") !== (setting.values !== undefined)) {
      issue(
        "values",
        setting.type === "enum"
          ? "is needed for an `enum` setting: list the values it takes"
          : "is only for an `enum` setting",
      );
    } else if (setting.default !== undefined) {
      const problem = settingValueProblem(setting, setting.default);
      if (problem !== undefined) issue("default", problem);
    }
    const fillTypes: readonly string[] = setting.fill ? FILL_TYPES[setting.fill] : [setting.type];
    if (!fillTypes.includes(setting.type)) {
      issue(
        "fill",
        `\`${setting.fill}\` fills only a ${fillTypes.map((type) => `\`${type}\``).join(" or ")} setting`,
      );
    }
    if (setting.module !== undefined && setting.fill !== "dashboard") {
      issue("module", "is only for a setting with `fill: dashboard`");
    }
    if ((setting.fill === "language") !== (setting.languages !== undefined)) {
      issue(
        "languages",
        setting.fill === "language"
          ? "is needed with `fill: language`: list the languages the app has"
          : "is only for a setting with `fill: language`",
      );
    }
    if (
      setting.languages !== undefined &&
      setting.default !== undefined &&
      !Object.values(setting.languages).includes(String(setting.default))
    ) {
      issue("default", "must be one of the values in `languages`");
    }
    if (setting.advanced && setting.required && setting.default === undefined) {
      issue("advanced", "needs a `default`: a member who never opens it gives it no value");
    }
  });

/** A secret the app reads from a variable: only a reference, which the vault fills. */
const SecretSchema = z
  .strictObject({
    /** Its key, such as `auth-key`. */
    key: NameSchema,
    /** What the dashboard calls it. */
    label: z.string().min(1),
    /** The variable the vault fills. */
    env: EnvVarNameSchema,
    /**
     * `user`: the member gives it; `generated`: OpsCrew generates it; `agent`: the token of an
     * agent of the project that reaches the dashboard module `module`, which the member's browser
     * makes and registers for the project.
     */
    source: z.enum(["user", "generated", "agent"]),
    /** With `source: agent` only: the module the agent's token reaches. */
    module: ModuleIdSchema.optional(),
    /**
     * With `source: user` only: the member may leave it empty, and the app deploys without it.
     * Left out, the member must give it.
     */
    optional: z.literal(true).optional(),
  })
  .superRefine((secret, ctx) => {
    if ((secret.source === "agent") !== (secret.module !== undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["module"],
        message:
          secret.source === "agent"
            ? "names the module the agent's token reaches: `source: agent` needs it"
            : "is only for `source: agent`, whose token reaches a module",
      });
    }
    if (secret.optional && secret.source !== "user") {
      ctx.addIssue({
        code: "custom",
        path: ["optional"],
        message: "is only for `source: user`, a secret the member may leave empty",
      });
    }
  });

/** One product's deployment template. */
export const TemplateSchema = z
  .strictObject({
    /** The template's id and its folder's name, such as `wordpress`. */
    id: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/, {
      message:
        "must be 2 to 41 lower-case letters, digits or hyphens, starting with a letter, such as `wordpress`",
    }),
    /** The product's name, such as `WordPress`. */
    name: z.string().min(1),
    /** One sentence on what the product is. */
    summary: z.string().min(1),
    /** Where the dashboard lists it. */
    category: z.enum([
      "cms",
      "forum",
      "mail",
      "media",
      "files",
      "automation",
      "identity",
      "git",
      "monitoring",
      "ai",
      "bot",
      "game",
      "radio",
      "dns",
    ]),
    /** `available`: offered in the dashboard; `example`: validation only, never offered. */
    stage: z.enum(["available", "example"]),
    /** How the template runs: Docker containers (`"docker"`, default), bare-metal LinuxGSM (`"linuxgsm"`), or mailcow's own installer (`"mailcow"`). */
    runtime: TemplateRuntimeSchema.optional(),
    /** Interactive game picker embedded inside the dashboard deploy flow (`"linuxgsm"` only). */
    picker: TemplatePickerSchema.optional(),
    /** The upstream project. */
    upstream: z.strictObject({
      /** The product's home page. */
      homepage: HttpsUrlSchema,
      /** Its source code. */
      source: HttpsUrlSchema,
      /** Its licence, as an SPDX id such as `GPL-2.0-or-later`. */
      licence: z.string().min(1),
    }),
    /** The product's version the images carry, such as `6.8.3`. */
    version: z.string().regex(/^\S+$/, { message: "must be a version such as `6.8.3`" }),
    /** The upstream's official release notes of `version`, as an https:// link. */
    releaseNotes: HttpsUrlSchema.optional(),
    /**
     * What an existing project moving to `version` must do: plain text, one paragraph, at most
     * 600 characters. Removed when a version needs nothing.
     */
    upgradeNote: PlainTextSchema.min(1)
      .max(600, { message: "must be at most 600 characters" })
      .optional(),
    /** Its images by name; `app` is required for Docker templates, and empty (`{}`) for bare-metal LinuxGSM or mailcow. */
    images: z.record(NameSchema, ImageSchema),
    /** The `app` image's working folder, absolute; required for Docker templates, omitted for bare-metal LinuxGSM or mailcow. */
    workdir: ContainerPathSchema.optional(),
    /** The web process behind the edge; absent for an app without one. */
    web: z
      .strictObject({
        /** The HTTP port the app listens on. */
        port: PortSchema,
        /**
         * A route that answers 200 once the app is up, such as `/health`: a path only. The core's
         * deploy (kamal-proxy's `--health-check-path`) joins it to the address as a path, so a `?`
         * would be sent as `%3F` and a query or fragment never reaches the app.
         */
        healthPath: UrlPathSchema.refine((path) => !/[?#]/.test(path), {
          message:
            "has `?` or `#`, but the core's health check takes a path only: it sends them encoded as part of the path, so the app never sees a query; use a route that answers 200 without one",
        }),
        /** The largest request body the edge lets through, in MB. */
        maxBodyMb: z.int().min(1).max(2048).optional(),
        /**
         * `true` when two copies of the app must never run at once, as when both would write one
         * folder: every deploy then stops the old version before the new one starts (the core's
         * `app.single`, 0.2.18). An older core can't promise that, so there the template has a
         * blocker (G11).
         */
        single: z.literal(true).optional(),
        /**
         * `true` when the app's answers never end, such as a radio stream: OpsCrew then refuses a
         * proxy, CDN or tunnel in front of it, which could cut the stream or hold it back (the core's
         * `app.streaming`, 0.2.18). An older core has no such field, so it is left out there.
         */
        streaming: z.literal(true).optional(),
        /**
         * `root` for an app whose own paths hold a name bots probe for, such as
         * `/files/site/.env`: the edge's rule then blocks such names only at the start of a path
         * (the core's `security.probeRule`, 0.2.18). An older core has no such field, so it is left
         * out there. Never for a WordPress site: the core refuses it.
         */
        probeRule: z.literal("root").optional(),
        /**
         * The longest a new version may take to answer `healthPath`, in seconds (the core's
         * `app.healthTimeoutSeconds`, 0.2.18). Without it, and on an older core, 60.
         */
        healthTimeoutSeconds: z.int().min(60).max(900).optional(),
      })
      .optional(),
    /**
     * How the core tells that an app without a `web` process is up, when the container running for
     * 30 seconds isn't enough, as for a game that downloads its files first: `command` runs in the
     * app's container, and exit code 0 means healthy; a deploy waits `startPeriodSeconds` (60 when
     * absent) and 90 seconds more for that. Never put a secret in the command. Only for the target
     * `server`. A start period needs core 0.2.15: before it such a check is left out, and the core
     * checks that the container keeps running, as it does without this field.
     *
     * `kind: linuxgsm` is for a game on LinuxGSM's image (core 0.2.18): a deploy waits until the
     * game itself runs, for up to `installSeconds` (1800 when absent) while LinuxGSM installs or
     * updates it. Before 0.2.18 it is left out like a start period.
     */
    healthCheck: z
      .discriminatedUnion("kind", [
        z.strictObject({
          kind: z.literal("command").optional(),
          command: CommandLineSchema.max(500, { message: "must be at most 500 characters" }),
          startPeriodSeconds: z.int().min(0).max(900).optional(),
        }),
        z.strictObject({
          kind: z.literal("linuxgsm"),
          installSeconds: z.int().min(300).max(7200).optional(),
        }),
      ])
      .optional(),
    /**
     * Public ports besides the web process's, such as a mail server's 25 and 587: at most 32, each
     * port and protocol once, never 22/tcp (SSH), 80/tcp or 443 (the edge) (the core's
     * `PublicPortsSchema`, 0.2.15).
     */
    ports: z
      .array(
        z.strictObject({
          ...PublicPortShape,
          /**
           * The image whose container listens on it: `app` (the default) or one of `companions`.
           * A port of another image stays a blocker (G3).
           */
          image: NameSchema.optional(),
        }),
      )
      .max(MAX_PUBLIC_PORTS)
      .optional(),
    /** Folders kept across deploys: at most 16, none inside another. */
    storage: z
      .array(
        z.strictObject({
          /** The folder, absolute, in the container. */
          path: ContainerPathSchema,
          /** What it keeps, such as `uploads`: one line of at most 160 characters. */
          purpose: SingleLineSchema(160),
          /**
           * The image whose container keeps it: `app` (the default) or one of `companions`, which
           * mounts it at `path`. A folder of another image stays a blocker (G4).
           */
          image: NameSchema.optional(),
          /**
           * How a snapshot copies it (`snapshot` in the core's `storage.files` or
           * `storage.volumes[]`, 0.2.18): `live` while the app runs; `stopped`, for a database's
           * files, which only make a whole copy while nothing writes to them; or `none`, for what
           * the app makes again. OpsCrew can't stop an app in a Portainer for a copy, so `stopped`
           * becomes `none` there, or `snapshotOnPortainer`. Left out, it is `live`, except for an
           * app's only folder on a Docker Swarm of the member's own, where the app stops.
           *
           * Adding or changing it moves nothing: the folder keeps its Docker volume.
           */
          snapshot: z.enum(["live", "stopped", "none"]).optional(),
          /**
           * With `snapshot: stopped`, how a Portainer copies it: `live`, when a copy made while the
           * app runs is still worth more than none, because most of the folder is plain files. The
           * template says what may not open again after a restore, and how to get it back.
           */
          snapshotOnPortainer: z.literal("live").optional(),
        }),
      )
      .max(MAX_STORAGE_FOLDERS)
      .optional(),
    /**
     * Images that run as containers of their own beside the app (the core's `companions`, 0.2.15):
     * at most 24. Each runs its image as it is, with its memory, its `command` if any, the app's
     * variables it names, and the `ports` and `storage` that name its image. `resources.memoryMb`
     * stays the app's own.
     */
    companions: z
      .array(
        z.strictObject({
          /** One of `images`, never `app`: also the container's name. */
          image: NameSchema,
          /** Its memory in MB. */
          memoryMb: MemoryMbSchema,
          /**
           * The user and group it runs as, `uid:gid` in digits, never root (the core's `user`,
           * 0.2.15). Every companion runs without Linux capabilities, so an image that starts as
           * root and switches to its own user can't switch: give that user here. Its kept folders
           * must be that user's in the app's image. Without it, the image's own user.
           */
          user: CompanionUserSchema.optional(),
          /**
           * Its command in exec form, one string per argument (the core's `command`, 0.2.15): it
           * replaces the image's `CMD`, and an image with an `ENTRYPOINT` gets it as arguments.
           * 1 to 64 arguments of 1 to 512 characters, with no control character. Without it, the
           * image's own `CMD` runs. It is written into `opscrew/declared.yaml`: never a secret.
           */
          command: z
            .array(CommandArgumentSchema)
            .min(1, { message: "is empty: give at least one argument, or leave `command` out" })
            .max(MAX_COMMAND_ARGUMENTS, {
              message: `has over ${MAX_COMMAND_ARGUMENTS} arguments, the core's most`,
            })
            .optional(),
          /** The variables of `settings`, `secrets` or `smtp` it is given, each once (at most 64). */
          envFrom: z.array(EnvVarNameSchema).min(1).max(64).optional(),
          /**
           * Its shared memory (/dev/shm) in MB, at most its `memoryMb`, whose limit it counts
           * toward (the core's `shmSizeMb`, 0.2.18). Without it, and on an older core, Docker's 64.
           */
          shmSizeMb: z.int().min(64).max(4096).optional(),
        }),
      )
      .min(1)
      .max(MAX_COMPANIONS)
      .optional(),
    /**
     * The companions that are up before `releaseCommand` runs, such as the app's own database (the
     * core's `app.dependsOn`, 0.2.18). An older core starts every companion after the command.
     */
    dependsOn: z.array(NameSchema).min(1).max(MAX_COMPANIONS).optional(),
    /** Backing services OpsCrew runs next to the app, from the core's service catalog. */
    services: z
      .array(
        z
          .strictObject({
            /** The service's kind (the core's self-hosted kinds), such as `mariadb`. */
            kind: SelfHostedServiceKindSchema,
            /** Refused: the core's service catalog chooses each service's version. */
            version: z
              .never({
                error:
                  "isn't taken: the core's service catalog chooses each service's version; remove it",
              })
              .optional(),
            /** Its memory in MB. */
            memoryMb: MemoryMbSchema,
            /** Its licence, as the core's service catalog names it. */
            licence: z.string().min(1),
            /**
             * What the core lets a template choose (from core 0.2.14): PostgreSQL's `extensions`,
             * and for Valkey, Redis and Dragonfly the `mode`, which they need: a `cache` may drop
             * entries when its memory is full, a `queue` never does.
             */
            options: z
              .strictObject({
                extensions: PostgresExtensionsSchema.optional(),
                mode: z.enum(["cache", "queue"]).optional(),
              })
              .optional(),
          })
          .superRefine(({ kind, options }, ctx) => {
            const issue = (path: string[], message: string) =>
              ctx.addIssue({ code: "custom", path, message });
            const withMode = MODE_KINDS.has(kind);
            if (withMode && options?.mode === undefined) {
              issue(["options", "mode"], `is missing: ${kind} runs as a \`cache\` or a \`queue\``);
            }
            if (!withMode && options?.mode !== undefined) {
              issue(
                ["options", "mode"],
                `isn't for ${kind}: only valkey, redis and dragonfly have a mode`,
              );
            }
            if (kind !== "postgres" && options?.extensions !== undefined) {
              issue(["options", "extensions"], `isn't for ${kind}: only postgres has extensions`);
            }
            if (!withMode && options !== undefined && Object.keys(options).length === 0) {
              issue(["options"], "is empty: remove it");
            }
          }),
      )
      .optional(),
    /** Processes that run from the `app` image beside the web process. */
    workers: z
      .array(
        z.strictObject({
          /** Its name, never one OpsCrew uses for its own containers. */
          name: ComponentNameSchema,
          /** The command it runs, on one line. */
          command: CommandLineSchema,
          /** Its memory in MB; the core's default when absent. */
          memoryMb: MemoryMbSchema.optional(),
          /**
           * How long a stop waits for it to finish what it does before it is ended, in seconds; the
           * core's default, 30, when absent.
           */
          stopGraceSeconds: z.int().min(5).max(600).optional(),
        }),
      )
      .optional(),
    /** What the app needs from its server. */
    resources: z.strictObject({
      /** Memory in MB. */
      memoryMb: z
        .strictObject({
          /** The least it runs with. */
          minimum: MemoryMbSchema,
          /** What it should have; generation gives the app this much. */
          recommended: MemoryMbSchema,
        })
        .refine((memory) => memory.minimum <= memory.recommended, {
          path: ["minimum"],
          message:
            "is above `recommended`: the least the app runs with can't exceed what it should have",
        }),
      /** Disk space in GB, for the app's data. */
      diskGb: z.number().positive(),
    }),
    /** Values the member gives at generation. */
    settings: z.array(SettingSchema).optional(),
    /** Secrets the app reads, as references the vault fills. */
    secrets: z.array(SecretSchema).optional(),
    /** How the app takes SMTP, when it sends mail. */
    smtp: SmtpUseSchema.superRefine((smtp, ctx) => {
      for (const field of ["host", "port", "tls", "from"] as const) {
        if (isCredentialName(smtp.env[field])) {
          ctx.addIssue({
            code: "custom",
            path: ["env", field],
            message:
              "looks like a credential: non-secret SMTP variables must not hold credential names",
          });
        }
      }
    }).optional(),
    /** What a mail server offers other apps. */
    provides: z
      .strictObject({
        /** SMTP for other apps. */
        smtp: z
          .strictObject({
            /** The submission port (STARTTLS), such as 587, when the server listens on one. */
            submission: PortSchema.optional(),
            /** The implicit-TLS port, such as 465. */
            implicitTls: PortSchema.optional(),
          })
          // Some servers listen only on implicit TLS by default (Stalwart: 465, no 587).
          .refine((smtp) => smtp.submission !== undefined || smtp.implicitTls !== undefined, {
            message: "name at least one of `submission` and `implicitTls`",
          })
          .optional(),
      })
      .optional(),
    /** What a mail server needs to send and receive mail, for a later preflight. */
    mail: z
      .strictObject({
        /** Whether it receives mail (inbound TCP 25). */
        inbound: z.boolean(),
        /** Whether it sends mail directly (outbound TCP 25). */
        outbound: z.boolean(),
        /** The DNS records it needs. */
        records: z.array(z.enum(["mx", "spf", "dkim", "dmarc", "ptr"])),
      })
      .optional(),
    /** Where it can be deployed. */
    targets: z.array(TemplateTargetSchema).min(1),
    /** The lifecycle actions it supports: shared ones, or `<extension id>.<action>`. */
    actions: z.array(z.string()),
    /**
     * One block per extension, keyed by the extension's id: its own settings, at most 8 KB as JSON.
     * In `gamesrv`, `query` says what the game answers for its player count, and `queries` says it
     * by LinuxGSM shortname on bare metal (`game-query.ts`).
     */
    extensions: z
      .record(
        NameSchema,
        z
          .record(z.string(), z.json())
          .refine(
            (block) =>
              new TextEncoder().encode(JSON.stringify(block)).length <= EXTENSION_BLOCK_BYTES,
            { message: "is over 8 KB as JSON: keep an extension's block small" },
          ),
      )
      .optional(),
    /** A command the core runs before each release starts, such as the app's migrations. */
    releaseCommand: CommandLineSchema.optional(),
    /** What the app's own container needs beyond the core's defaults. */
    app: z
      .strictObject({
        /**
         * Linux capabilities added back to the app's container after the core's
         * `cap_drop: [ALL]`, such as `[SETUID, SETGID]` for an image that drops to its own user
         * at start: 1 to 8 of {@link CAP_ADD_ALLOWLIST}, each once (the core's `app.capAdd`,
         * 0.2.15). Only on targets that keep it ({@link CAP_ADD_KEPT_ON}).
         */
        capAdd: CapAddSchema,
      })
      .optional(),
    /**
     * A game server's settings, the core's declared `game` (0.2.15): `console` says how a console
     * command reaches the game. `linuxgsm`: a relay from the game's own image types it into the
     * game's tmux session in a GameServerManagers LinuxGSM image. `attach`, the core's default,
     * writes to the container's stdin, which a LinuxGSM game never reads, and the reply says
     * `unconfirmed`. `rcon`: sends commands over the game's RCON on a private network, with
     * `rcon.port` and `rcon.passwordVar` (which OpsCrew generates; never declare it in `settings`,
     * `secrets` or `smtp` here, and never publish `rcon.port` as a public TCP port of the app).
     * `linuxgsm` takes `rcon` too, with `commands: true`: from the core's 0.2.18, commands then go
     * over RCON and the reply has the game's answer.
     */
    game: z
      .strictObject({
        /** How a console command reaches the game. */
        console: z.enum(["linuxgsm", "attach", "rcon"]),
        /**
         * With `console: rcon`, or `console: linuxgsm` and `commands: true`: the TCP port the game
         * listens on for RCON in its container, and the variable it reads RCON's password from
         * (generated by OpsCrew).
         */
        rcon: z
          .strictObject({
            /**
             * The port of RCON in the game's container: a TCP port that is never a public one of the
             * app, but for FiveM the game's own port, over UDP.
             */
            port: PortSchema,
            /**
             * The variable the game reads RCON's password from, generated by OpsCrew: never
             * declared in `settings` or `smtp`. With `commands` it may be a generated one of
             * `secrets`, for a game whose RCON takes its admin password. Not for FiveM.
             */
            passwordVar: EnvVarNameSchema,
            /**
             * What the game speaks, when that isn't Source RCON. With `commands` only: `webrcon`
             * (Rust), `telnet` (7 Days to Die) or `fivem`, whose RCON is on the port players use.
             */
            protocol: z.enum(DOCKER_COMMAND_RCON_PROTOCOLS).optional(),
            /**
             * The game's own command set, for a game whose players OpsCrew's agent can act on in
             * Docker. Without it a plan can't allow controls over them. An older core gets none.
             */
            dialect: z.enum(DIALECT_IDS).optional(),
            /**
             * With `console: linuxgsm` only: console commands go over RCON instead of the game's tmux
             * session, so the reply has the game's answer (the core's 0.2.18). A command fails while
             * RCON does; it is never typed into the session instead. So the image's own start step
             * must turn RCON on, with the password in `passwordVar`, before the game starts.
             */
            commands: z.literal(true).optional(),
            /**
             * With `commands` and Source RCON only: the game's answers carry packet id 0 or the
             * login's instead of the command's, as Palworld's do, and without this no answer arrives
             * (the core's 0.2.18). For exactly the games the core's own list marks so, since others
             * send unasked packets with these ids: {@link gameHasZeroId}.
             */
            zeroId: z.literal(true).optional(),
          })
          .optional(),
      })
      .optional(),
    /**
     * Optional versioned game-control descriptors and/or references to shared descriptors with
     * safe per-game overrides (issue #45, aligned with Core 091 / ADR 0043). Only for `category: game`.
     */
    gameControls: TemplateGameControlsSchema.optional(),
  })
  .superRefine((template, ctx) => {
    const runtime = templateRuntime(template);
    if (runtime === "docker") {
      if (!Object.hasOwn(template.images, "app")) {
        ctx.addIssue({
          code: "custom",
          path: ["images"],
          message: "needs an `app` image: the one the starter `Dockerfile` runs",
        });
      }
      if (template.workdir === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["workdir"],
          message: "is required: give the app image's working folder, absolute",
        });
      }
      if (template.picker !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["picker"],
          message: "is only for `runtime: linuxgsm`; remove it or set `runtime: linuxgsm`",
        });
      }
      if (template.web !== undefined && template.healthCheck !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["healthCheck"],
          message:
            "is for an app without `web`, whose `healthPath` is its check; remove `healthCheck`, or remove `web`",
        });
      } else if (template.healthCheck !== undefined && template.targets.includes("portainer")) {
        ctx.addIssue({
          code: "custom",
          path: ["healthCheck"],
          message:
            "is for an app on a server: OpsCrew runs no app without `web` in a Portainer; remove `portainer` from `targets`",
        });
      }
      if (template.healthCheck?.kind === "linuxgsm" && template.game?.console !== "linuxgsm") {
        ctx.addIssue({
          code: "custom",
          path: ["healthCheck", "kind"],
          message:
            "is for a game on LinuxGSM's image: set `game.console` to `linuxgsm`, or give a `command`",
        });
      }
    } else if (runtime === "linuxgsm") {
      if (template.healthCheck !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["healthCheck"],
          message: "bare-metal LinuxGSM runs no container to check; remove `healthCheck`",
        });
      }
      for (const [i, target] of template.targets.entries()) {
        if (target === "portainer") {
          ctx.addIssue({
            code: "custom",
            path: ["targets", i],
            message:
              "bare-metal LinuxGSM runs only on a dedicated Linux server and cannot run on Portainer; remove `portainer` from `targets`",
          });
        }
      }
      if (template.game?.console === "attach") {
        ctx.addIssue({
          code: "custom",
          path: ["game", "console"],
          message:
            'Console mode "attach" is for Docker containers only; bare-metal LinuxGSM supports "linuxgsm" (direct tmux) or "rcon" (loopback-only)',
        });
      }
      if (template.game?.rcon?.port !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["game", "rcon", "port"],
          message:
            "bare-metal LinuxGSM configures loopback RCON per instance via `inputs.linuxgsm.rconPort`; remove `game.rcon.port`",
        });
      }
      if (template.web !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["web"],
          message: "bare-metal LinuxGSM runs no HTTP web process behind the edge; remove `web`",
        });
      }
      if (template.storage !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["storage"],
          message:
            "bare-metal LinuxGSM manages persistent storage under `/srv/gamesrv/<appSlug>`; remove `storage`",
        });
      }
      if (template.services !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["services"],
          message: "bare-metal LinuxGSM runs no backing services; remove `services`",
        });
      }
      if (template.workers !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["workers"],
          message: "bare-metal LinuxGSM runs no container worker processes; remove `workers`",
        });
      }
      if (template.companions !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["companions"],
          message: "bare-metal LinuxGSM runs no companion containers; remove `companions`",
        });
      }
      if (template.app !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["app"],
          message: "bare-metal LinuxGSM runs no Docker container; remove `app`",
        });
      }
    } else if (runtime === "mailcow") {
      for (const [i, target] of template.targets.entries()) {
        if (target === "portainer") {
          ctx.addIssue({
            code: "custom",
            path: ["targets", i],
            message:
              "mailcow needs a server of its own and cannot run on Portainer; remove `portainer` from `targets`",
          });
        }
      }
      if (Object.keys(template.images).length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["images"],
          message:
            "mailcow's own installer manages its containers from OpsCrew's pinned release; set `images: {}`",
        });
      }
      if (template.picker !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["picker"],
          message: "is only for `runtime: linuxgsm`; remove it",
        });
      }
      if (template.web !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["web"],
          message:
            "mailcow serves its own webmail and admin page on a server of its own; remove `web`",
        });
      }
      if (template.workdir !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["workdir"],
          message: "mailcow manages its own folder on the server; remove `workdir`",
        });
      }
      if (template.storage !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["storage"],
          message: "mailcow manages its own volumes and snapshots on its server; remove `storage`",
        });
      }
      if (template.services !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["services"],
          message: "mailcow brings its own MariaDB and Redis; remove `services`",
        });
      }
      if (template.workers !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["workers"],
          message: "mailcow runs its own containers; remove `workers`",
        });
      }
      if (template.companions !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["companions"],
          message: "mailcow runs its own containers; remove `companions`",
        });
      }
      if (template.app !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["app"],
          message: "mailcow runs its own containers; remove `app`",
        });
      }
      if (template.healthCheck !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["healthCheck"],
          message: "mailcow's containers have their own checks; remove `healthCheck`",
        });
      }
      if (template.releaseCommand !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["releaseCommand"],
          message: "mailcow runs no release command; remove `releaseCommand`",
        });
      }
      if (template.game !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["game"],
          message: "mailcow is a mail server, not a game server; remove `game`",
        });
      }
      if (template.smtp !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["smtp"],
          message:
            "a mailcow template is a mail server itself, not an app sending through an SMTP relay; remove `smtp`",
        });
      }
      if ((template.settings ?? []).length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["settings"],
          message:
            "mailcow takes its mail host name, first mail domain and time zone via `inputs.mailcow`; remove `settings`",
        });
      }
      if ((template.secrets ?? []).length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["secrets"],
          message:
            "mailcow's own installer generates its passwords on the server; remove `secrets`",
        });
      }
    }
    // A bad `workdir` is reported on its own; no folder can be inside it then.
    const workdirOk =
      template.workdir !== undefined && ContainerPathSchema.safeParse(template.workdir).success;
    for (const [i, { path }] of (workdirOk ? (template.storage ?? []) : []).entries()) {
      if (relativeToWorkdir(template.workdir as string, path) !== undefined) continue;
      ctx.addIssue({
        code: "custom",
        path: ["storage", i, "path"],
        message: `isn't inside the template's \`workdir\` (\`${template.workdir}\`): the core keeps a folder relative to the app, so put it under the working folder`,
      });
    }
    containerParts(template, ctx);
    if (template.app !== undefined) {
      for (const [i, target] of template.targets.entries()) {
        if (CAP_ADD_KEPT_ON[target]) continue;
        ctx.addIssue({
          code: "custom",
          path: ["targets", i],
          message: `leaves out \`app.capAdd\`, so the app would start there without the capabilities it needs: remove this target or \`app\``,
        });
      }
    }
    if (template.game !== undefined) {
      const { console: kind, rcon } = template.game;
      if (kind === "rcon" && rcon === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["game", "rcon"],
          message:
            "is required with `console: rcon`: name RCON's TCP port and the variable holding its password",
        });
      } else if (kind === "linuxgsm" && rcon !== undefined && rcon.commands === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["game", "rcon"],
          message:
            "needs `commands: true` with `console: linuxgsm`, for console commands over RCON; add it, or remove `rcon`",
        });
      } else if (kind === "linuxgsm" && rcon?.dialect !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["game", "rcon", "dialect"],
          message:
            "is only for `console: rcon`: with `commands` RCON is for console commands alone",
        });
      } else if (kind === "rcon" && rcon?.commands !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["game", "rcon", "commands"],
          message:
            "is only for `console: linuxgsm`: with `console: rcon` commands go over RCON anyway",
        });
      } else if (kind === "rcon" && rcon?.protocol !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["game", "rcon", "protocol"],
          message: "is only for `console: linuxgsm` with `commands: true`; remove it",
        });
      } else if (kind === "attach" && rcon !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["game", "rcon"],
          message:
            "is only for `console: rcon`, or for `console: linuxgsm` with `commands: true`; remove it, or set `console: rcon`",
        });
      }
      if (rcon?.zeroId !== undefined) {
        const problem =
          rcon.protocol !== undefined
            ? `is only for Source RCON, and \`protocol\` is \`${rcon.protocol}\``
            : rcon.dialect !== undefined
              ? `can't be set with \`dialect: ${rcon.dialect}\`, which already says how its game answers`
              : rcon.commands === undefined
                ? "is only for `console: linuxgsm` with `commands: true`"
                : undefined;
        if (problem !== undefined) {
          ctx.addIssue({
            code: "custom",
            path: ["game", "rcon", "zeroId"],
            message: `${problem}; remove it`,
          });
        }
      }
      if (rcon !== undefined) {
        const declaredVariables = new Set([
          ...settingVariables(template),
          ...(template.secrets ?? [])
            // The game's admin password, which OpsCrew makes in the variable as it does for RCON.
            .filter(
              (s) =>
                s.source !== "generated" || rcon.commands !== true || rcon.protocol === "fivem",
            )
            .map((s) => s.env),
          ...Object.values(template.smtp?.env ?? {}),
        ]);
        if (declaredVariables.has(rcon.passwordVar)) {
          ctx.addIssue({
            code: "custom",
            path: ["game", "rcon", "passwordVar"],
            message:
              "is declared in `settings`, `secrets` or `smtp`, but OpsCrew generates RCON's password in it; remove it from the template's variables",
          });
        }
        const exposed = [...(template.ports ?? []), ...openable(template)].some(
          (p) => p.protocol === "tcp" && (p.image ?? "app") === "app" && p.port === rcon.port,
        );
        // FiveM has its RCON on the port players use, over UDP; the TCP half of that port isn't RCON.
        if (exposed && rcon.protocol !== "fivem") {
          ctx.addIssue({
            code: "custom",
            path: ["game", "rcon", "port"],
            message:
              "is also a public TCP port of the app in `ports` or `settings[].opens`, which would expose RCON to the internet; remove it there, or give RCON another port",
          });
        }
      }
    }
    if (template.gameControls !== undefined && template.category !== "game") {
      ctx.addIssue({
        code: "custom",
        path: ["gameControls"],
        message: "is only for `category: game` templates; remove `gameControls`",
      });
    } else if (
      template.gameControls?.descriptors !== undefined &&
      template.gameControls.controls !== undefined
    ) {
      const context = gameControlContextFor(template);
      const byId = new Map(template.gameControls.descriptors.map((d) => [d.id, d]));
      for (const [index, ref] of template.gameControls.controls.entries()) {
        const base = byId.get(ref.id);
        if (base === undefined) continue;
        for (const problem of checkControlPrerequisites(base, context, `controls[${index}]`)) {
          ctx.addIssue({
            code: "custom",
            path: ["gameControls", "controls", index],
            message: problem.message,
          });
        }
      }
    }
    for (const [key, schema, only] of [
      ["query", GameQueryFactSchema, "docker"],
      ["queries", GameQueryFactsSchema, "linuxgsm"],
    ] as const) {
      const fact = template.extensions?.gamesrv?.[key];
      if (fact === undefined) continue;
      const path = ["extensions", "gamesrv", key];
      if (runtime !== only) {
        ctx.addIssue({
          code: "custom",
          path,
          message:
            only === "docker"
              ? "is for a template of one game; with `runtime: linuxgsm`, give each game's under `queries`, by its shortname"
              : "is only for `runtime: linuxgsm`; give this template's game its own `query`",
        });
        continue;
      }
      for (const issue of schema.safeParse(fact).error?.issues ?? []) {
        ctx.addIssue({ code: "custom", path: [...path, ...issue.path], message: issue.message });
      }
    }
    unique(
      ctx,
      "variable",
      [
        ...(template.settings ?? []).flatMap(({ env }, i) =>
          env === undefined ? [] : [{ value: env, path: ["settings", i, "env"] }],
        ),
        ...(template.secrets ?? []).map((s, i) => ({ value: s.env, path: ["secrets", i, "env"] })),
        ...Object.entries(template.smtp?.env ?? {}).map(([field, env]) => ({
          value: env,
          path: ["smtp", "env", field],
        })),
      ],
      "give each value its own variable",
    );
    unique(
      ctx,
      "key",
      [
        ...(template.settings ?? []).map((s, i) => ({
          value: s.key,
          path: ["settings", i, "key"],
        })),
        ...(template.secrets ?? []).map((s, i) => ({ value: s.key, path: ["secrets", i, "key"] })),
      ],
      "give each setting and secret its own key",
    );
    for (const [i, action] of template.actions.entries()) {
      if ((SHARED_ACTIONS as readonly string[]).includes(action)) continue;
      const extension = EXTENSION_ACTION.exec(action)?.[1];
      if (extension === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["actions", i],
          message: `is neither a shared action (${SHARED_ACTIONS.join(", ")}) nor an extension's (\`<extension id>.<action>\`)`,
        });
      } else if (!Object.hasOwn(template.extensions ?? {}, extension)) {
        ctx.addIssue({
          code: "custom",
          path: ["actions", i],
          message: `is an action of the extension \`${extension}\`, which needs an \`extensions.${extension}\` block in this template`,
        });
      }
    }
  });
export type Template = z.infer<typeof TemplateSchema>;

/** The variables of `template`'s settings: all but a switch that only opens a port has one. */
export function settingVariables(template: Pick<Template, "settings">): string[] {
  return (template.settings ?? []).flatMap(({ env }) => (env === undefined ? [] : [env]));
}

/** The ports `template`'s settings can open, whether or not they are on. */
function openable(template: Pick<Template, "settings">): z.infer<typeof OpenedPortSchema>[] {
  return (template.settings ?? []).flatMap(({ opens }) => (opens === undefined ? [] : [opens]));
}

/** A setting that opens a public port while it is on. */
export type PortSwitch = NonNullable<Template["settings"]>[number] & {
  opens: z.infer<typeof OpenedPortSchema>;
};

/** `template`'s settings that open a port and are on in `settings`, the member's values by key. */
export function openedPorts(
  template: Pick<Template, "settings">,
  settings: Readonly<Record<string, SettingValue>>,
): PortSwitch[] {
  return (template.settings ?? []).filter(
    (setting): setting is PortSwitch =>
      setting.opens !== undefined && settings[setting.key] === true,
  );
}

/** `template` with the ports of {@link openedPorts} among its own; itself when there are none. */
export function withOpenedPorts(
  template: Template,
  settings: Readonly<Record<string, SettingValue>>,
): Template {
  const opened = openedPorts(template, settings).map(
    ({ opens: { about: _about, risk: _risk, connect: _connect, ...port } }) => port,
  );
  if (opened.length === 0) return template;
  return { ...template, ports: [...(template.ports ?? []), ...opened] };
}

/**
 * The rules between `ports`, `storage` and `companions` that the core's declared app holds them to
 * (0.2.15), so what generation writes from them always fits it.
 */
function containerParts(template: Template, ctx: z.RefinementCtx): void {
  const issue = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: "custom", path, message });
  const companions = template.companions ?? [];
  const companionImages = new Set(companions.map((companion) => companion.image));
  const owner = (path: (string | number)[], image: string | undefined) => {
    if (image === undefined || Object.hasOwn(template.images, image)) return;
    issue(path, `names the image \`${image}\`, which the template's \`images\` lacks`);
  };

  for (const [i, port] of (template.ports ?? []).entries()) {
    owner(["ports", i, "image"], port.image);
    if (
      port.protocol === "tcp" &&
      (port.image ?? "app") === "app" &&
      port.port === template.web?.port
    ) {
      issue(
        ["ports", i, "port"],
        "is the app's web port: published as a public port it would reach the app past the edge's TLS and login; serve it through `web.port` alone",
      );
    }
    const reserved =
      templateRuntime(template) === "mailcow"
        ? port.port === 22 && port.protocol === "tcp"
        : RESERVED_PORTS.has(`${port.port}/${port.protocol}`);
    if (reserved) {
      issue(
        ["ports", i, "port"],
        templateRuntime(template) === "mailcow"
          ? `${port.port}/${port.protocol} is reserved for host SSH; choose another port`
          : `${port.port}/${port.protocol} is the core's own (SSH, or the edge's HTTP and HTTPS): serve the web through \`web.port\`, and choose another port for anything else`,
      );
    }
  }
  for (const [i, { opens }] of (template.settings ?? []).entries()) {
    if (opens === undefined) continue;
    const path = ["settings", i, "opens"];
    if (templateRuntime(template) !== "docker") {
      issue(path, "is only for a template that runs in containers; remove it");
      continue;
    }
    const { image = "app" } = opens;
    if (image !== "app" && !companionImages.has(image)) {
      issue(
        [...path, "image"],
        `names \`${image}\`, which is neither \`app\` nor one of \`companions\``,
      );
    }
    if (RESERVED_PORTS.has(`${opens.port}/${opens.protocol}`)) {
      issue(
        [...path, "port"],
        `${opens.port}/${opens.protocol} is the core's own (SSH, or the edge's HTTP and HTTPS): choose another port`,
      );
    }
  }
  unique(
    ctx,
    "public port",
    [
      ...(template.ports ?? []).map((p, i) => ({
        value: `${p.port}/${p.protocol}`,
        path: ["ports", i, "port"],
      })),
      ...(template.settings ?? []).flatMap(({ opens }, i) =>
        opens === undefined
          ? []
          : [{ value: `${opens.port}/${opens.protocol}`, path: ["settings", i, "opens", "port"] }],
      ),
    ],
    "list each port and protocol once",
  );
  if ((template.ports ?? []).length + openable(template).length > MAX_PUBLIC_PORTS) {
    issue(
      ["ports"],
      `has over ${MAX_PUBLIC_PORTS} public ports with those \`settings\` open, the core's most`,
    );
  }

  const storage = template.storage ?? [];
  for (const [i, folder] of storage.entries()) {
    owner(["storage", i, "image"], folder.image);
    const earlier = storage.slice(0, i).find((other) => nested(folder.path, other.path));
    if (earlier !== undefined) {
      issue(
        ["storage", i, "path"],
        `is \`${earlier.path}\` or nested with it: the core keeps each folder on a volume of its own, so give each a separate folder`,
      );
    }
    if (
      folder.snapshotOnPortainer !== undefined &&
      (folder.snapshot !== "stopped" || !template.targets.includes("portainer"))
    ) {
      issue(
        ["storage", i, "snapshotOnPortainer"],
        "is only for a folder with `snapshot: stopped` in a template with the target `portainer`; remove it",
      );
    }
    if (folder.image === undefined || !companionImages.has(folder.image)) continue;
    if (
      !COMPANION_MOUNT.test(folder.path) ||
      folder.path.length > MAX_MOUNT_LENGTH ||
      folder.path === "/etc" ||
      BLOCKED_MOUNTS.some((path) => folder.path === path || folder.path.startsWith(`${path}/`))
    ) {
      issue(
        ["storage", i, "path"],
        "can't be mounted in a companion: the core takes at most 240 characters, only letters, digits, `.`, `_`, `-` and `/`, and never `/etc` itself, `/proc`, `/sys`, `/dev`, `/var/run` or the Docker socket",
      );
    }
  }

  for (const [i, name] of (template.dependsOn ?? []).entries()) {
    if (companionImages.has(name)) continue;
    issue(["dependsOn", i], `names \`${name}\`, which isn't one of \`companions\``);
  }
  unique(
    ctx,
    "companion",
    (template.dependsOn ?? []).map((value, i) => ({ value, path: ["dependsOn", i] })),
    "list each companion once",
  );
  if (template.dependsOn !== undefined && template.releaseCommand === undefined) {
    issue(["dependsOn"], "is what the release command needs: give a `releaseCommand` or remove it");
  }

  const variables = new Set([
    ...settingVariables(template),
    ...(template.secrets ?? []).map((secret) => secret.env),
    ...Object.values(template.smtp?.env ?? {}),
  ]);
  const workers = new Set((template.workers ?? []).map((worker) => worker.name));
  const services = new Set((template.services ?? []).map(serviceName));
  unique(
    ctx,
    "container name",
    [
      ...(template.services ?? []).map((service, i) => ({
        value: serviceName(service),
        path: ["services", i],
      })),
      ...(template.workers ?? []).map((worker, i) => ({
        value: worker.name,
        path: ["workers", i, "name"],
      })),
    ],
    "rename the worker or keep one of the two services: the core names a service's container after its mode, `db` for postgres, or its kind",
  );
  for (const [i, companion] of companions.entries()) {
    if (companion.shmSizeMb !== undefined && companion.shmSizeMb > companion.memoryMb) {
      issue(
        ["companions", i, "shmSizeMb"],
        `must be at most the companion's memoryMb (${companion.memoryMb}), whose limit it counts toward`,
      );
    }
    const path = ["companions", i, "image"];
    if (companion.image === "app") {
      issue(path, "is the app's own image, which the web process runs: name another of `images`");
    } else if (!Object.hasOwn(template.images, companion.image)) {
      owner(path, companion.image);
    } else if (RESERVED_NAMES.has(companion.image)) {
      issue(
        path,
        `is a name OpsCrew uses itself (${[...RESERVED_NAMES].join(", ")}): rename the image`,
      );
    } else if (workers.has(companion.image) || services.has(companion.image)) {
      issue(
        path,
        `is also a worker's or a service's name: the core runs each under its own name, so rename the image`,
      );
    }
    for (const [j, name] of (companion.envFrom ?? []).entries()) {
      if (variables.has(name)) continue;
      issue(
        ["companions", i, "envFrom", j],
        `names \`${name}\`, which none of \`settings\`, \`secrets\` and \`smtp\` declares: a companion gets only the app's variables`,
      );
    }
    unique(
      ctx,
      "variable",
      (companion.envFrom ?? []).map((name, j) => ({
        value: name,
        path: ["companions", i, "envFrom", j],
      })),
      "list each variable once",
    );
  }
  unique(
    ctx,
    "companion image",
    companions.map((companion, i) => ({
      value: companion.image,
      path: ["companions", i, "image"],
    })),
    "list each image once",
  );
}

/** Adds an issue for each value in `entries` that an earlier entry already has. */
function unique(
  ctx: z.RefinementCtx,
  what: string,
  entries: { value: string; path: (string | number)[] }[],
  advice: string,
): void {
  const seen = new Set<string>();
  for (const { value, path } of entries) {
    if (seen.has(value)) {
      ctx.addIssue({
        code: "custom",
        path,
        message: `uses the ${what} \`${value}\` twice in this template; ${advice}`,
      });
    }
    seen.add(value);
  }
}
