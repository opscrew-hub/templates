/**
 * The settings of each Docker game that may be edited (`catalog/game-settings.yaml`): its files, and
 * in each the fields with their types and limits, or why the game has none. A description never
 * grants anything: only the plan the owner approves does. A file of its own, because a reader of an
 * earlier schema refuses a field it doesn't know in a template, and leaves other files alone.
 *
 * The fields follow OpsCrew's typed config grants (`GameServerTypedConfigSchema` in its plan schema,
 * from 0.2.18), plus a `label` for people and secrets that are named so that nobody edits them.
 */
import { z } from "zod";
import { type Template, templateRuntime } from "./template";

/** Where the settings' file is in the catalog. */
export const GAME_SETTINGS_CATALOG_FILE = "catalog/game-settings.yaml";

/** The file formats the core's agent reads and edits. */
export const GAME_CONFIG_FORMATS = [
  "json",
  "ini",
  "properties",
  "keyvalue",
  "cvars",
  "xml",
  "yaml",
  "armacfg",
  "sii",
  "toml",
  "lua",
  "unturned",
  "miniyaml",
] as const;
export type GameConfigFormat = (typeof GAME_CONFIG_FORMATS)[number];

/** The core's limits, less than which a plan must stay. */
export const GAME_CONFIG_LIMITS = {
  typedFiles: 8,
  grantedFieldsPerFile: 200,
  pointerLength: 256,
  pointerTokens: 8,
  stringBytes: 256,
  enumValues: 32,
  enumValueLength: 64,
  totalJsonBytes: 40 * 1024,
} as const;

const FORMAT_EXTENSIONS: Readonly<Record<GameConfigFormat, readonly string[]>> = {
  json: [".json", ".eco", ".config"],
  ini: [".ini", ".cfg", ".conf"],
  properties: [".properties"],
  keyvalue: [".properties", ".ini", ".cfg", ".conf", ".txt"],
  cvars: [".cfg", ".con"],
  xml: [".xml", ".conf"],
  yaml: [".yml", ".yaml", ".txt"],
  armacfg: [".cfg"],
  sii: [".sii", ".cfg"],
  toml: [".toml"],
  lua: [".lua", ".cfg"],
  unturned: [".txt"],
  miniyaml: [".yaml"],
};

/** Formats with their own true and false, where a boolean takes no `text`. */
const OWN_BOOLEAN_FORMATS: ReadonlySet<GameConfigFormat> = new Set(["json", "toml", "lua"]);

/** Formats whose names the game matches in any letter case. */
const CASELESS_FORMATS: ReadonlySet<GameConfigFormat> = new Set([
  "ini",
  "cvars",
  "armacfg",
  "sii",
  "unturned",
]);

/**
 * The core's name rules for a granted field (`gameConfigPointerIssue` in its plan-schema): a name
 * that looks like a secret is refused in every access, and one that marks a port, an address, code, a
 * location, loaded content, a database or who the admins are only when it's editable. Its lists,
 * copied: a field it refuses would stop a project's design.
 */
const CORE_SECRET_PARTS =
  /^(?:.*PASS|.*PW|PASSWORD|PASSWD|PWD|SECRETS?|TOKENS?|KEYS?|O?AUTH|CREDENTIALS?|PRIVATE|PRIVKEY|APIKEY|SALT|WEBHOOK|DSN|COOKIES?|SESSIONS?|CERT|CERTIFICATE)$/;
const CORE_SECRET_WORDS =
  /password|passwd|secret|token|credential|apikey|privkey|privatekey|authkey|webhook/i;
/**
 * Ordinary words that end in PASS, the core's `ORDINARY_GAME_CONFIG_PASS_WORDS`, copied (TREPASS is
 * how Project Zomboid writes it). Only a whole part of a name is one; `lobbypass` is a password.
 */
const ORDINARY_PASS_WORDS: ReadonlySet<string> = new Set(
  `BYPASS COMPASS ENCOMPASS GYROCOMPASS ASTROCOMPASS TRESPASS TREPASS OVERPASS UNDERPASS
  SURPASS`.split(/\s+/),
);
const CORE_READ_ONLY_PARTS = new Set(
  `PORT IP ADDRESS BIND HOST URL URI ENDPOINT RCON QUERY EXEC CMD COMMAND SCRIPT PATH DIR DIRECTORY
  FOLDER FILE MOD MODS PLUGIN PLUGINS WORKSHOP EXE EXES EXECUTABLE DLL LIBRARY ADDON MODULE ARG ARGS
  ARGV FILENAME FS PROXY DATABASE CONNECTIONSTRING`.split(/\s+/),
);
const CORE_READ_ONLY_ENDINGS =
  /(?:PORT|HOST|ADDRESS|URL|PATH|DIR|COMMAND|CMD|FILE|EXE|DLL|ARGS|FILENAME|SCRIPT)$/;
/** Common game words with those endings, which stay editable, and endings of longer ones. */
const CORE_EDITABLE_PARTS = new Set(
  `REPORT IMPORT EXPORT SPORT AIRPORT NADIR PASSPORT SEAPORT SPACEPORT HELIPORT SKYPORT HOVERPORT
  CARPORT DEPORT RAPPORT HEADDRESS FOOTPATH EMPATH SOCIOPATH PSYCHOPATH HURL FURL UNFURL DEFILE
  TRANSCRIPT MANUSCRIPT SUBSCRIPT SUPERSCRIPT POSTSCRIPT CONSCRIPT PRESCRIPT NONDESCRIPT`.split(
    /\s+/,
  ),
);
const CORE_EDITABLE_ENDINGS = /(?:PROFILE|GHOST|SUPPORT|TELEPORT|TRANSPORT|VIEWPORT)$/;
/**
 * Who the admins or moderators are: the last word, or before a word for a list. In the middle of a
 * sentence (`only_admins_can_pause`) it is a setting like another.
 */
const CORE_ADMINS =
  /(ADMIN|MODERATOR)S?(?: ?(?:STEAM|USER|PLAYER))?(?:$| ?(?:LIST|IDS?|UIDS?|GUIDS?|NAMES|USERS|PLAYERS|GROUPS|ACCOUNTS|FILES?)(?: |$))/;
/** What a server is started with: `launchOptions`, `JAVA_OPTS`. */
const CORE_START_OPTIONS = /(LAUNCH|JAVA|JVM|STARTUP) ?(?:OPTIONS?|OPTS?)(?: |$)/;

/** Settings of an `armacfg` file that hold code the server runs: Arma 3's and DayZ's event handlers. */
const ARMACFG_CODE =
  /^(?:(?:on[A-Z]|oN|O[nN]).*|(?:onuserconnected|onuserdisconnected|onuserkicked|doubleiddetected|onhackeddata|onunsigneddata|ondifferentdata|regularcheck|onplayerjoinattempt|onautoselectrole|onplayerselectrole))$/;

/** A name's parts in capitals, split at punctuation and camelCase. */
function nameParts(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.toUpperCase());
}

/**
 * A name's parts as the read-only rule compares them: also split where digits begin or end, with
 * `IPs` as one word and `IPv4` as IP.
 */
const readOnlyNameParts = (name: string): string[] =>
  nameParts(name.replace(/IPv/g, "Ipv").replace(/(?<=[A-Z]{2})s(?![a-z])/g, "S"))
    .flatMap((part) => part.split(/(?<=[A-Z])(?=[0-9])|(?<=[0-9])(?=[A-Z])/))
    .map((part) => (part.startsWith("IPV") ? "IP" : part));

const DIGITS = /^[0-9]+$/;
const wordsOf = (name: string): string =>
  readOnlyNameParts(name)
    .filter((part) => !DIGITS.test(part))
    .join(" ");

/** A part without the ending of a plural: `PATHS`, `ADDRESSES` and `DIRECTORIES` too. */
const singular = (part: string): string =>
  part.replace(/IES$/, "Y").replace(/(?<=SS|X)ES$|(?<!S)S$/, "");

const isReadOnlyPart = (part: string): boolean =>
  CORE_READ_ONLY_PARTS.has(part) ||
  (CORE_READ_ONLY_ENDINGS.test(part) &&
    !CORE_EDITABLE_PARTS.has(part) &&
    !CORE_EDITABLE_ENDINGS.test(part));

/** The part of a name that keeps its field read-only to the core (`readOnlyNamePart` there). */
function readOnlyPart(name: string): string | undefined {
  const parts = readOnlyNameParts(name);
  const found = parts
    .flatMap((part) => [part, singular(part)])
    .find((part) => isReadOnlyPart(part));
  if (found !== undefined) return found;
  const words = wordsOf(name);
  const who = CORE_ADMINS.exec(words)?.[1];
  if (who !== undefined) return who;
  const start = CORE_START_OPTIONS.exec(words)?.[1];
  if (start !== undefined) return `${start} OPTIONS`;
  const pair = parts.some(
    (part, at) => part === "CONNECTION" && singular(parts[at + 1] ?? "") === "STRING",
  );
  return pair ? "CONNECTION STRING" : undefined;
}

/**
 * The part of a name above a field that keeps it read-only whatever its own name is (the core's
 * `readOnlyCollection`): a list of admins or moderators (`/admins/bob`), or for a field named with
 * digits only (`/ports/1`) the nearest name that isn't. A block of one (`/admin/level`) is no list.
 */
function readOnlyCollectionPart(tokens: readonly string[]): string | undefined {
  const above = tokens.slice(0, -1);
  const admins = above
    .map(wordsOf)
    .find((words) => CORE_ADMINS.test(words) && !/(?:ADMIN|MODERATOR)$/.test(words));
  if (admins !== undefined) return CORE_ADMINS.exec(admins)?.[1];
  if (!DIGITS.test(tokens.at(-1) ?? "")) return undefined;
  const name = above.findLast((token) => !DIGITS.test(token));
  return name === undefined ? undefined : readOnlyPart(name);
}

/** The core's names whose word Session doesn't make them secret, at a name's end. */
const HARMLESS_SESSION = /(^|[/.])(?:SessionName|SessionSettings|GameSession)$/;
/** How the section of an Unreal game's own session ends. */
const OWN_SESSION = /(?:Game|Save)Session$/;

/**
 * Each name of a pointer without the part that is a harmless session's. The section of
 * an `ini` file may also end in `GameSession` or `SaveSession` after a game's own name, as
 * `MordhauGameSession` and `FGSaveSession` do. What is left of a name is still checked, and so is
 * every key in the section.
 */
export function withoutHarmlessSessions(tokens: readonly string[], format?: string): string[] {
  return tokens.map((token, index) =>
    format === "ini" && tokens.length > 1 && index === 0 && OWN_SESSION.test(token)
      ? token.replace(OWN_SESSION, "")
      : token.replace(HARMLESS_SESSION, "$1"),
  );
}

/** Whether an `armacfg` setting is an event handler: a name like `onUserConnected`, or a known one. */
const runsArmaCode = (name: string) =>
  ARMACFG_CODE.test(name) || ARMACFG_CODE.test(name.toLowerCase());

/**
 * Names this catalog refuses beyond the core's: who may join, a world's folder, whether players are
 * checked, and a key's file. Compared in small letters, without punctuation. A message shown to
 * players (`/messages/whitelist`) isn't one.
 */
const CATALOG_READ_ONLY =
  /^(?:(?:enforce)?(?:white|allow|ban|block|black|deny)list(?:ed)?|banned(?:players|ips)?|ops|operators|onlinemode|levelname|allowedcheatersteamids|.*keystore)$/;

/** Why this catalog refuses to offer a field for a change by its name, if it does. */
function catalogNameIssue(
  tokens: readonly string[],
  access: "read" | "read-write",
): string | false {
  if (access === "read" || tokens.at(-2) === "messages") return false;
  const name = tokens.at(-1) ?? "";
  return (
    CATALOG_READ_ONLY.test(name.replace(/[^A-Za-z0-9]+/g, "").toLowerCase()) &&
    `"${name}" is who may join, a world's folder or a key's file, which this catalog never offers for a change`
  );
}

/** Why the core refuses to grant a field by its names, if it does. */
function coreNameIssue(
  tokens: readonly string[],
  format: GameConfigFormat,
  access: "read" | "read-write",
): string | false {
  const xml = format === "xml" ? xmlPath(tokens) : undefined;
  const named = xml
    ? [...xml.steps.flatMap(({ names }) => names), ...(xml.attribute ? [xml.attribute] : [])]
    : tokens;
  const at = withoutHarmlessSessions(named, format).findIndex(
    (name) =>
      CORE_SECRET_WORDS.test(name) ||
      nameParts(name).some(
        (part) => CORE_SECRET_PARTS.test(part) && !ORDINARY_PASS_WORDS.has(part),
      ),
  );
  const secret = named[at];
  if (secret !== undefined) return `"${secret}" looks like a secret to the core, which refuses it`;
  if (access === "read") return false;
  // What the field is: its last name, or in XML the last element, its selecting value and the attribute.
  const own = xml
    ? [xml.steps.at(-1)?.names[0], xml.steps.at(-1)?.names[2], xml.attribute]
    : [tokens.at(-1)];
  const code = format === "armacfg" && own.find((name) => runsArmaCode(name ?? ""));
  if (code) return `"${code}" holds code the server runs`;
  const part =
    readOnlyCollectionPart(tokens) ??
    own.map((name) => readOnlyPart(name ?? "")).find((found) => found !== undefined);
  return part !== undefined && `holds ${part}, which the core grants only with \`access: "read"\``;
}

/** Printable ASCII without `"` and `\`, as the core requires of a pointer. */
const POINTER_CHARACTERS = /^[\x20\x21\x23-\x5b\x5d-\x7e]*$/;

/** A field whose name says it holds a secret is only ever declared secret, never editable. */
const SECRET_NAME = /pass|secret|token|rcon|apikey|gslt/i;

/**
 * A name or a pointer without the parts that only look like a password (`ORDINARY_PASS_WORDS`), as
 * in `Bypass_No_Building_Zones` and `ShowCompass`. One that spells `password` or `passwd` with what
 * follows (`BypassWord`) stays whole, as the core refuses it.
 */
export const withoutOrdinaryPassWords = (name: string): string =>
  /passw(?:or)?d/i.test(name)
    ? name
    : name
        .split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|(?=[^A-Za-z0-9])|(?<=[^A-Za-z0-9])/)
        .map((part) => (ORDINARY_PASS_WORDS.has(part.toUpperCase()) ? "-" : part))
        .join("");

/**
 * Names a `cvars` file runs as console commands, or that hold a credential under a harmless name:
 * the core's `GAME_CONFIG_CVARS_COMMANDS`, copied, in lower case. Never a field.
 */
const CVARS_COMMANDS: ReadonlySet<string> = new Set(
  `exec execifexists exec_async execwithwhitelist include run vstr
  alias unalias bind unbind unbindall bindtoggle cmd wait defer
  script script_execute script_reload_code lua_run lua_openscript ent_fire
  plugin plugin_load plugin_unload meta sm loadfs reloadfs unloadfs
  ensure start stop refresh restart quit exit killserver shutdown
  set seta sets setu setr setinfo serverinfo localinfo toggle
  incrementvar multvar cycle reset unset cvar_reset cvar_restart
  map devmap gamemap spmap spdevmap changelevel changelevel2 changemap
  map_restart map_rotate fast_restart nextmap maps load save loadgame
  say say_team tell kick kickid kickall clientkick onlykick tempban
  tempbanuser tempbanclient ban banid banuser banclient banip banaddr
  unban unbanid unbanuser addip removeip removeid ownerid moderatorid
  removeowner removemoderator removeallids bot_add bot_kick god give status users stats
  add_ace add_principal remove_ace remove_principal
  sm_cvar sm_rcon sm_execcfg sm_kick sm_ban sm_addban sm_unban sm_map
  oxide.grant oxide.revoke oxide.group oxide.usergroup oxide.load oxide.unload oxide.reload
  o.grant o.revoke o.group o.usergroup o.load o.unload o.reload
  c.grant c.revoke c.group c.usergroup c.load c.unload c.reload
  server.writecfg server.readcfg server.stop server.restart server.save
  writecfg readcfg tv_record tv_stoprecord
  writeid writeip writeconfig host_writeconfig listid listip condump
  log logaddress_add logaddress_add_http logaddress_del logaddress_delall
  record stoprecord play screenshot echo echoln rem heartbeat
  rcon connect reconnect disconnect endpoint_add_tcp endpoint_add_udp
  load_server_icon add_vote clear_votes
  sv_setsteamaccount mysql_connection_string`.split(/\s+/),
);

interface XmlPath {
  /** Each element's name, then its selecting attribute's name and value. */
  steps: { names: string[] }[];
  attribute?: string;
}

/**
 * An `xml` pointer's tokens: elements from the root, each `name` or `name[@attribute=value]`, and at
 * the end optionally `@attribute`; undefined when they aren't that.
 */
function xmlPath(tokens: readonly string[]): XmlPath | undefined {
  const attribute = /^@([A-Za-z_][A-Za-z0-9_.:-]*)$/.exec(tokens.at(-1) ?? "")?.[1];
  const steps: { names: string[] }[] = [];
  for (const token of attribute === undefined ? tokens : tokens.slice(0, -1)) {
    const step =
      /^([A-Za-z_][A-Za-z0-9_.:-]*)(?:\[@([A-Za-z_][A-Za-z0-9_.:-]*)=([^[\]]+)\])?$/.exec(token);
    if (!step) return undefined;
    steps.push({ names: step.slice(1).filter((name) => name !== undefined) });
  }
  if (steps.length === 0) return undefined;
  return { steps, ...(attribute !== undefined && { attribute }) };
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NAME_PATTERNS: Partial<Record<GameConfigFormat, RegExp>> = {
  cvars: /^[A-Za-z_][A-Za-z0-9_.:-]*$/,
  armacfg: IDENTIFIER,
  lua: IDENTIFIER,
  sii: /^[A-Za-z_][A-Za-z0-9_.]*$/,
  miniyaml: /^[^\s:#](?:[^:#]*[^\s:#])?$/,
};

/** Why the core refuses the shape of a pointer in a file of this format, if it does. */
function shapeIssue(tokens: readonly string[], format: GameConfigFormat): string | false {
  const line = (key: string) =>
    /[=:\s[\];#]/.test(key) && "names a key or section no line of a text file can hold";
  const pattern = NAME_PATTERNS[format];
  if (pattern && !tokens.every((token) => pattern.test(token))) {
    return `names what a ${format} file can't hold as one value`;
  }
  switch (format) {
    case "properties":
    case "keyvalue":
    case "cvars": {
      const key = tokens[0] ?? "";
      if (tokens.length !== 1) return `must be /<key> in a ${format} file`;
      if (format === "cvars") return false;
      return line(key) || (key.startsWith(format === "keyvalue" ? "//" : "!") && "names a comment");
    }
    case "ini": {
      if (tokens.length > 3) {
        return "must be /<key>, /<section>/<key> or /<section>/<key>/<member> in an ini file";
      }
      const [section, key] = tokens.length === 1 ? ["", tokens[0] ?? ""] : tokens;
      return (
        line(key ?? "") ||
        (section?.includes("]") && "names a key or section no line of a text file can hold") ||
        (/^[+\-.!]/.test(key ?? "") && "names an Unreal list line") ||
        (tokens.length === 3 &&
          !IDENTIFIER.test(tokens[2] ?? "") &&
          "names a packed value's member no line can hold")
      );
    }
    case "sii":
      return tokens.length > 2 && "must be /<class>/<name> or /<name> in a sii file";
    default:
      break;
  }
  if (tokens.length > GAME_CONFIG_LIMITS.pointerTokens) {
    return `may name at most ${GAME_CONFIG_LIMITS.pointerTokens} nested members`;
  }
  if (format === "json") {
    // A name of digits is an object's member: the core's JSON reader never enters an array.
    return tokens.includes("-") && "must not name an array element";
  }
  if (format === "yaml") return tokens.includes("<<") && "names a merge key";
  if (format === "xml") {
    const path = xmlPath(tokens);
    if (!path) return "must go from the root element to an attribute or an element's text";
    return (
      path.attribute !== undefined &&
      path.steps.at(-1)?.names[1] === path.attribute &&
      "selects its element by the attribute it names"
    );
  }
  return false;
}

/** RFC 6901 tokens of a pointer, unescaped (`~1` is `/`, `~0` is `~`). */
export function pointerTokens(pointer: string): string[] {
  return pointer
    .slice(1)
    .split("/")
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));
}

const pointerSchema = z
  .string()
  .min(2)
  .max(GAME_CONFIG_LIMITS.pointerLength)
  .regex(/^\//, "must start with `/`")
  .regex(POINTER_CHARACTERS, 'must be printable ASCII without `"` or `\\`')
  .refine((pointer) => !/~[^01]|~$/.test(pointer), "must escape `~` as `~0` and `/` as `~1`")
  .refine((pointer) => pointerTokens(pointer).every((token) => token.length > 0), {
    message: "must not hold an empty member name",
  });

const fieldBase = {
  pointer: pointerSchema.refine((pointer) => !SECRET_NAME.test(withoutOrdinaryPassWords(pointer)), {
    message: "names a secret; declare it with `secret: true`, which is never editable",
  }),
  label: z.string().min(1).max(80),
  access: z.enum(["read", "read-write"]).default("read-write"),
};

const enumValue = z
  .string()
  .min(1)
  .max(GAME_CONFIG_LIMITS.enumValueLength)
  .refine(
    (value) => [...value].every((c) => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) !== 0x7f),
    "must not hold control characters",
  );

const booleanSpelling = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,32}$/, "must be 1 to 32 letters, digits, `.`, `_` or `-`");

const minNotAboveMax = {
  path: ["min"],
  message: "must not be above max",
};

export const GameConfigFieldSchema = z.discriminatedUnion("type", [
  z
    .strictObject({
      ...fieldBase,
      type: z.literal("string"),
      maxLength: z.int().min(1).max(GAME_CONFIG_LIMITS.stringBytes),
      enum: z
        .array(enumValue)
        .min(1)
        .max(GAME_CONFIG_LIMITS.enumValues)
        .refine((values) => new Set(values).size === values.length, "must not repeat a value")
        .optional(),
    })
    .refine(
      (field) =>
        (field.enum ?? []).every(
          (value) => new TextEncoder().encode(value).length <= field.maxLength,
        ),
      { path: ["enum"], message: "holds a value longer than maxLength" },
    ),
  z
    .strictObject({ ...fieldBase, type: z.literal("integer"), min: z.int(), max: z.int() })
    .refine((field) => field.min <= field.max, minNotAboveMax),
  z
    .strictObject({ ...fieldBase, type: z.literal("number"), min: z.number(), max: z.number() })
    .refine((field) => field.min <= field.max, minNotAboveMax),
  z.strictObject({
    ...fieldBase,
    type: z.literal("boolean"),
    /** How a text file spells true and false, exactly; `true` and `false` when left out. */
    text: z
      .tuple([booleanSpelling, booleanSpelling])
      .refine(([on, off]) => on !== off, "must give two different spellings")
      .optional(),
  }),
]);
export type GameConfigEditableField = z.output<typeof GameConfigFieldSchema>;

/**
 * A secret the file holds, declared so every reader knows it: never granted, never shown with
 * a value, never accepted in a change. It takes no `access`, so it can't be marked editable.
 */
export const GameConfigSecretFieldSchema = z.strictObject({
  pointer: pointerSchema,
  type: z.enum(["string", "integer", "number", "boolean"]),
  secret: z.literal(true),
  label: z.string().min(1).max(80).optional(),
});
export type GameConfigSecretField = z.output<typeof GameConfigSecretFieldSchema>;

export type GameConfigField = GameConfigEditableField | GameConfigSecretField;

/** Whether a described field is a declared secret. */
export function isSecretConfigField(field: GameConfigField): field is GameConfigSecretField {
  return "secret" in field && field.secret === true;
}

/**
 * A pointer's names as its file compares them: in any letter case where the game does, as the core.
 * A format this file doesn't know is compared exactly.
 */
export function comparedTokens(pointer: string, format: string): string[] {
  const tokens = pointerTokens(pointer);
  return (CASELESS_FORMATS as ReadonlySet<string>).has(format)
    ? tokens.map((token) => token.toLowerCase())
    : tokens;
}

/** Whether two pointers' {@link comparedTokens} name one setting, or one is inside the other. */
export function overlaps(a: readonly string[], b: readonly string[]): boolean {
  const shorter = a.length <= b.length ? a : b;
  const longer = shorter === a ? b : a;
  return shorter.every((token, index) => token === longer[index]);
}

/**
 * The core's rules for a granted file's path (`gameServerWritableConfigPathIssue` in its
 * plan schema), copied: folders and files that LinuxGSM or the system reads, or that hold secrets.
 */
const CORE_REFUSED_FOLDERS =
  /^(?:\.ssh|\.git|secrets|lgsm|config-lgsm|tmux|environment\.d|systemd|user-tmpfiles\.d|\.?pip|\.?gnupg)$/i;
const CORE_REFUSED_FILES =
  /^(?:\..*|pip\.conf|secrets(?:[.-].*)?|authorized_keys|id_(?:rsa|ed25519|ecdsa)(?:\..*)?|.*\.(?:env|pem|key|p12|pfx|jks))$/i;

/** Whether the core takes a path, which is relative to the game's data folder. */
function coreTakesPath(path: string): boolean {
  const segments = path.split("/");
  return (
    segments.every(
      (segment) => /^[A-Za-z0-9._-]+$/.test(segment) && segment !== "." && segment !== "..",
    ) &&
    !/(?:^|\/)\.config\/containers\//i.test(path) &&
    !/^opscrew$/i.test(segments[0] ?? "") &&
    !segments.slice(0, -1).some((segment) => CORE_REFUSED_FOLDERS.test(segment)) &&
    !CORE_REFUSED_FILES.test(segments.at(-1) ?? "")
  );
}

const ConfigPathSchema = z.string().min(1).max(240).refine(coreTakesPath, {
  message:
    "must be a path relative to the game's data folder that the core takes, such as `serverfiles/server.properties`: letters, digits, `.`, `_` and `-` between single `/`, no `.` or `..`, no hidden, secrets or key file, and nothing in LinuxGSM's or the system's own folders",
});

export const GameConfigFileSchema = z
  .strictObject({
    /** Relative to the game's data folder: `root` of its template's entry. */
    path: ConfigPathSchema,
    format: z.enum(GAME_CONFIG_FORMATS),
    /**
     * True for a file the game writes back while it runs or as it stops: it is changed only while
     * the game is stopped. Any other change counts from the game's next start.
     */
    requireStopped: z.boolean().optional(),
    fields: z
      .array(
        z.union([GameConfigSecretFieldSchema, GameConfigFieldSchema], {
          error:
            "must be a setting (`pointer`, `label`, `type` and that type's limits), or a secret (`pointer`, `type` and `secret: true`), which takes no `access` or limits and is never edited",
        }),
      )
      .min(1)
      .max(GAME_CONFIG_LIMITS.grantedFieldsPerFile),
  })
  .superRefine((file, ctx) => {
    const lower = file.path.toLowerCase();
    if (!FORMAT_EXTENSIONS[file.format].some((ext) => lower.endsWith(ext))) {
      ctx.addIssue({
        code: "custom",
        path: ["format"],
        message: `doesn't match the file: ${file.format} takes ${FORMAT_EXTENSIONS[file.format].join(", ")}`,
      });
    }
    const seen: string[][] = [];
    for (const [index, field] of file.fields.entries()) {
      const tokens = pointerTokens(field.pointer);
      const issue =
        shapeIssue(tokens, file.format) ||
        (!isSecretConfigField(field) &&
          ((file.format === "cvars" &&
            // Rust takes its global commands with `global.` in front too.
            CVARS_COMMANDS.has((tokens[0] ?? "").toLowerCase().replace(/^(?:global\.)+/, "")) &&
            "names a console command or a credential, which the core refuses") ||
            coreNameIssue(tokens, file.format, field.access) ||
            catalogNameIssue(tokens, field.access)));
      if (issue) {
        ctx.addIssue({ code: "custom", path: ["fields", index, "pointer"], message: issue });
      }
      if (OWN_BOOLEAN_FORMATS.has(file.format) && "text" in field && field.text !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["fields", index, "text"],
          message: `isn't for ${file.format} files, which have their own true and false`,
        });
      }
      const compared = comparedTokens(field.pointer, file.format);
      if (seen.some((other) => overlaps(other, compared))) {
        ctx.addIssue({
          code: "custom",
          path: ["fields", index, "pointer"],
          message: "repeats or contains another field's pointer",
        });
      }
      seen.push(compared);
    }
  });
export type GameConfigFile = z.output<typeof GameConfigFileSchema>;

export const GameConfigFilesSchema = z
  .array(GameConfigFileSchema)
  .max(GAME_CONFIG_LIMITS.typedFiles)
  .superRefine((files, ctx) => {
    const paths = files.map((file) => file.path);
    if (new Set(paths).size !== paths.length) {
      ctx.addIssue({ code: "custom", message: "must not describe the same file twice" });
    }
    const bytes = new TextEncoder().encode(JSON.stringify(files)).length;
    if (bytes >= GAME_CONFIG_LIMITS.totalJsonBytes) {
      ctx.addIssue({
        code: "custom",
        message: `takes ${bytes} bytes as JSON; a plan allows fewer than ${GAME_CONFIG_LIMITS.totalJsonBytes}`,
      });
    }
  });

const LabelSchema = z.string().regex(/^[a-z][a-z0-9-]*$/, {
  message: "must be a label such as `minecraft-java`: lower-case letters, digits and `-`",
});
const CitesSchema = z.array(LabelSchema).min(1);

/** What a kind of file holds, for every game that has one. */
const ProfileSchema = z.strictObject({
  format: GameConfigFileSchema.shape.format,
  requireStopped: GameConfigFileSchema.shape.requireStopped,
  /** Where the settings, their meaning and their limits come from. */
  source: CitesSchema,
  /** The settings, and every secret the file can hold, declared with `secret: true`. */
  fields: GameConfigFileSchema.shape.fields,
});

const DescribedSchema = z.strictObject({
  /** The game's data folder in the container, one of the template's `storage` folders. */
  root: z.string().regex(/^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/, {
    message: "must be the game's data folder in the container, such as `/data`",
  }),
  configFields: z
    .array(z.strictObject({ path: ConfigPathSchema, profile: LabelSchema }))
    .min(1)
    .max(GAME_CONFIG_LIMITS.typedFiles),
  /** Where the files' paths come from. */
  source: CitesSchema,
});

const NotDescribedSchema = z.strictObject({
  /** Why the game has no setting to edit, and where its settings are: people read it. */
  reason: z.string().trim().min(20).max(400),
  source: CitesSchema,
});

/** `catalog/game-settings.yaml`. */
export const GameSettingsSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    /** The date the sources were read. */
    read: z.iso.date(),
    sources: z.record(
      LabelSchema,
      z.strictObject({ url: z.url({ protocol: /^https$/ }), says: z.string().min(1) }),
    ),
    profiles: z.record(LabelSchema, ProfileSchema),
    /** Every Docker game template, by its id. */
    templates: z.record(
      LabelSchema,
      z.union([DescribedSchema, NotDescribedSchema], {
        error:
          "must have the game's `root`, `configFields` and `source`, or a specific `reason` (20 to 400 characters) and its `source`",
      }),
    ),
  })
  .superRefine((file, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    const cited = new Set<string>();
    const cites = (path: string[], labels: readonly string[]) => {
      for (const [i, label] of labels.entries()) {
        cited.add(label);
        if (!Object.hasOwn(file.sources, label)) {
          issue([...path, "source", i], `cites \`${label}\`, which \`sources\` doesn't list`);
        }
      }
    };
    for (const [name, profile] of Object.entries(file.profiles)) {
      cites(["profiles", name], profile.source);
    }
    const used = new Set<string>();
    for (const [id, entry] of Object.entries(file.templates)) {
      const path = ["templates", id];
      cites(path, entry.source);
      if (!("configFields" in entry)) continue;
      let known = true;
      for (const [i, { profile }] of entry.configFields.entries()) {
        used.add(profile);
        if (Object.hasOwn(file.profiles, profile)) continue;
        known = false;
        issue(
          [...path, "configFields", i, "profile"],
          `is \`${profile}\`, which \`profiles\` doesn't list`,
        );
      }
      if (!known) continue;
      const files = GameConfigFilesSchema.safeParse(resolveFiles(file.profiles, entry));
      for (const wrong of files.error?.issues ?? []) {
        ctx.addIssue({ ...wrong, path: [...path, "configFields", ...wrong.path] });
      }
    }
    for (const name of Object.keys(file.profiles)) {
      if (!used.has(name)) issue(["profiles", name], "is used by no template; remove it");
    }
    for (const label of Object.keys(file.sources)) {
      if (!cited.has(label)) issue(["sources", label], "is cited by nothing; remove it");
    }
  });
export type GameSettings = z.output<typeof GameSettingsSchema>;

/** Each of a template's files with its profile's settings. */
function resolveFiles(
  profiles: Readonly<Record<string, z.output<typeof ProfileSchema>>>,
  entry: z.output<typeof DescribedSchema>,
): GameConfigFile[] {
  return entry.configFields.flatMap(({ path, profile: name }) => {
    const profile = Object.hasOwn(profiles, name) ? profiles[name] : undefined;
    if (profile === undefined) return [];
    const { format, requireStopped, fields } = profile;
    return [{ path, format, ...(requireStopped !== undefined && { requireStopped }), fields }];
  });
}

/** What is known of a Docker game's settings. */
export type GameSettingsFact =
  | {
      /** The data folder in the container that each file's path starts in. */
      root: string;
      configFields: readonly GameConfigFile[];
    }
  | { reason: string };

/** The settings of the Docker game template `id`, or why it has none; undefined when unknown. */
export function gameSettingsOf(settings: GameSettings, id: string): GameSettingsFact | undefined {
  const entry = Object.hasOwn(settings.templates, id) ? settings.templates[id] : undefined;
  if (entry === undefined) return undefined;
  if (!("configFields" in entry)) return { reason: entry.reason };
  return { root: entry.root, configFields: resolveFiles(settings.profiles, entry) };
}

/** Why `template` doesn't fit the settings' file: a Docker game needs an entry there. */
export function gameSettingsProblem(
  template: Template,
  settings: GameSettings,
): string | undefined {
  if (template.category !== "game" || templateRuntime(template) === "linuxgsm") return undefined;
  const fact = gameSettingsOf(settings, template.id);
  if (fact === undefined) {
    return `isn't in \`${GAME_SETTINGS_CATALOG_FILE}\`: add \`${template.id}\` under \`templates\` there, with its \`configFields\`, or a \`reason\` for having none`;
  }
  if ("reason" in fact) return undefined;
  if ((template.storage ?? []).some(({ path }) => path === fact.root)) return undefined;
  return `keeps no \`storage\` at \`${fact.root}\`, the \`root\` of its settings in \`${GAME_SETTINGS_CATALOG_FILE}\``;
}
