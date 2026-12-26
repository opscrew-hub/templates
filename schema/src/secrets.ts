/**
 * Secret-shaped strings, which no template field or file may hold: a template carries secrets only
 * as the names of variables the vault fills. A small list of well-known shapes; the loader of
 * OpsCrew's dashboard runs its own redactor over every string as a second check.
 */

/** A secret-shaped string found in a text: what it looks like and its line. Never its value. */
export interface SecretFinding {
  /** What it looks like, such as `a GitHub token`. */
  shape: string;
  /** Its line, from 1. */
  line: number;
}

/** Credential shapes, each found anywhere in a line. */
const SHAPES: readonly { shape: string; pattern: RegExp }[] = [
  {
    shape: "a private key",
    pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
  },
  {
    shape: "a GitHub token",
    pattern: /\b(?:gh[opsur]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
  },
  { shape: "a GitLab token", pattern: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { shape: "a Slack token", pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  {
    shape: "a Slack webhook address",
    pattern: /https:\/\/hooks\.slack\.com\/services\/T[A-Za-z0-9]+\/B[A-Za-z0-9]+\/[A-Za-z0-9]+/g,
  },
  { shape: "an AWS access key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { shape: "a Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}/g },
  { shape: "a Stripe secret key", pattern: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{10,}/g },
  { shape: "an npm token", pattern: /\bnpm_[A-Za-z0-9]{36}/g },
  // 84 letters and digits with `AZDO` at offset 76, as the core's `azure-devops-token` rule finds it.
  {
    shape: "an Azure DevOps token",
    pattern: /(?<![A-Za-z0-9])[A-Za-z0-9]{76}AZDO[A-Za-z0-9]{4}(?![A-Za-z0-9])/g,
  },
  // Bitbucket Cloud Access Token (`ATCTT…`, as core 062's `bitbucket-token` rule finds it);
  // excludes preceding `+` and `/` so base64 payloads containing `/ATCTT…` don't match.
  {
    shape: "a Bitbucket Cloud token",
    pattern: /(?<![A-Za-z0-9_+/-])ATCTT[A-Za-z0-9_=:-]{20,}(?![A-Za-z0-9_-])/g,
  },
  // A run of 20 letters and digits keeps out hyphenated words such as `sk-learn`.
  { shape: "an `sk-` API key", pattern: /\bsk-[A-Za-z0-9_-]*[A-Za-z0-9]{20}/g },
];

const PASSWORD_SHAPE = "a password assignment";
const CREDENTIAL_SHAPE = "a credential assignment";

/** Splits an identifier into lower-case words across separators (`_`, `-`, `.`) and camelCase. */
function identifierWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
}

/** A password-family word: `pass`, `password`, `passwd`, `passphrase`, `passfile`, `pw`, … */
const PASSWORD_WORD = /^(?:pass(?:word|wd|phrase|file|code|key)?|pw\d*)$/;

/** Ordinary English words ending in `pass` that are not credentials. */
const NON_CREDENTIAL_PASS = /^(?:by|com|sur|tres)pass$/;

/** Concatenated password-family suffix with no separator, such as `dbpass` or `adminpasswd`. */
const PASSWORD_SUFFIX = /pass(?:word|wd|phrase|file|code|key)?$/;

/** Non-password credential words: `secret`, `token`, `credential`, and whole-word `cred`. */
const OTHER_CREDENTIAL_WORD = /^(?:secrets?|tokens?|credentials?|creds?)$/;

/** Prefix words that qualify a trailing `key` as a credential. */
const CREDENTIAL_KEY_PREFIX =
  /^(?:api|app|auth|access|admin|client|db|encrypt(?:ion)?|gpg|hmac|jwt|licen[cs]e|master|pass|pgp|priv(?:ate)?|secret|server|service|session|sign(?:ing)?|ssh|ssl|tls|token|webhook)$/;

/** Concatenated non-password credential suffix, such as `apikey`, `mysecret`, or `apitoken`. */
const OTHER_CREDENTIAL_SUFFIX =
  /(?:secrets?|tokens?|credentials?|(?:api|app|auth|access|admin|client|db|encrypt(?:ion)?|gpg|hmac|jwt|licen[cs]e|master|pass|pgp|priv(?:ate)?|secret|server|service|session|sign(?:ing)?|ssh|ssl|tls|token|webhook)keys?)$/;

type CredentialKind = "password" | "credential";

function credentialWordKind(word: string): CredentialKind | undefined {
  if (NON_CREDENTIAL_PASS.test(word)) return undefined;
  if (PASSWORD_WORD.test(word) || PASSWORD_SUFFIX.test(word)) return "password";
  if (
    word === "key" ||
    word === "keys" ||
    OTHER_CREDENTIAL_WORD.test(word) ||
    OTHER_CREDENTIAL_SUFFIX.test(word)
  ) {
    return "credential";
  }
  return undefined;
}

/**
 * Whether `name` (a setting's key, an environment variable, or a config field) looks like a
 * credential: `pass` (including `password`, `passwd`, `passphrase`, `passfile`), a whole-word
 * `pw`, `secret`, `token`, `key`, or `credential`.
 *
 * Shared by the template schema, the file/YAML secret scan, and generation so every check agrees
 * and fails closed.
 */
export function isCredentialName(name: string): boolean {
  return identifierWords(name).some((word) => credentialWordKind(word) !== undefined);
}

/**
 * Whether an assignment key in a file or YAML object names a credential value (its terminal word
 * matches {@link isCredentialName}, excluding bare schema/code `key` and non-credential metadata
 * suffixes such as `password_min_length` or `password_file`).
 */
function assignmentCredentialKind(key: string): CredentialKind | undefined {
  if (!isCredentialName(key)) return undefined;
  const words = identifierWords(key);
  const last = words[words.length - 1];
  if (last === undefined) return undefined;
  const kind = credentialWordKind(last);
  if (kind === undefined) return undefined;
  if (last === "key" || last === "keys") {
    const prev = words[words.length - 2];
    if (prev === undefined) return undefined;
    if (!CREDENTIAL_KEY_PREFIX.test(prev) && credentialWordKind(prev) === undefined) {
      return undefined;
    }
  }
  return kind;
}

/** A bare value: no quotes, spaces or YAML block markers. */
const BARE = `[^\\s"'#;,|>]+`;

/** Candidate `key`/`value` assignment shapes on a line; group 1 is the key, groups 2+ the value. */
const ASSIGNMENT_PATTERNS: readonly {
  pattern: RegExp;
  dockerfileEnvOnly?: true;
  /** Matches password-family keys only (so `env -u *_TOKEN` in exec arrays does not false-positive). */
  passwordOnly?: true;
  /** Value sits inside a lookahead after `match[0]`; mask spans are computed after `match[0]`. */
  valueInLookahead?: true;
}[] = [
  // A quoted value: `password: "<value>"`, `'password' => '<value>'`, `$pw = '<value>'`.
  {
    pattern:
      /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)["']?[ \t]*(?:=>|:=|=|:)[ \t]*(?:"([^"]*)"|'([^']*)')/gi,
  },
  // A comma-separated function call's first arguments: `define('DB_PASSWORD', '<value>')`,
  // `os.environ.setdefault("DB_PASSWORD", "<value>")`, `cfg.set('password', '<value>')`.
  {
    pattern: /\([ \t]*["']?([A-Za-z0-9_.-]+)["']?[ \t]*,[ \t]*(?:"([^"]*)"|'([^']*)')/gi,
  },
  // A comma-separated function call's trailing arguments: `cfg.set(sec, 'password', '<value>')`.
  {
    pattern: /["']([A-Za-z0-9_.-]+)["'][ \t]*,[ \t]*(?:"([^"]*)"|'([^']*)')[ \t]*\)/gi,
  },
  // Quoted comma-separated list items (exec arrays, CLI arg lists): `CMD ["server", "--password", "<value>"]`.
  // Lookahead keeps `"--password"` unconsumed after `"server",` so consecutive tokens are all checked.
  {
    passwordOnly: true,
    valueInLookahead: true,
    pattern: /["']([A-Za-z0-9_.-]+)["'](?=[ \t]*,[ \t]*(?:"([^"]*)"|'([^']*)'))/gi,
  },
  // A bare value: `PASSWORD=<value>`, `export …`, `password: <value>`, or `--password=<value>`.
  {
    pattern: new RegExp(
      `(?:^[ \\t]*(?:(?:export|env|arg)[ \\t]+|-[ \\t]+)?|--)([A-Za-z0-9_.-]+)[ \\t]*[:=][ \\t]*(${BARE})(?=\\s|$)`,
      "gi",
    ),
  },
  // A Dockerfile ENV or ARG in space form: `ENV DB_PASSWORD <value>`, `ENV DB_PASSWORD "<value>"`.
  {
    dockerfileEnvOnly: true,
    pattern: new RegExp(
      `^[ \\t]*(?:env|arg)[ \\t]+([A-Za-z0-9_.-]+)[ \\t]+(?:"([^"]*)"|'([^']*)'|(${BARE}))(?=\\s|$)`,
      "gi",
    ),
  },
  // A Dockerfile ENV or ARG with `=` pairs: `ENV A=1 DB_PASSWORD=<value>`.
  {
    dockerfileEnvOnly: true,
    pattern: new RegExp(
      `(?<=[ \\t])([A-Za-z0-9_.-]+)[ \\t]*=[ \\t]*(?:"([^"]*)"|'([^']*)'|(${BARE}))(?=\\s|$)`,
      "gi",
    ),
  },
];

const DOCKERFILE_ENV_LINE = /^[ \t]*(?:env|arg)[ \t]+/i;

/** Credentials in an address: `https://user:<value>@host`. */
const URL_CREDENTIALS = {
  shape: "credentials in a URL",
  pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:([^\s@/]+)@/gi,
};

/**
 * Whether a credential's value is written out: not empty, not entirely one reference (`$VAR`,
 * `${VAR}`, `${VAR:-}`, `${VAR#*:}`, `%{env:VAR}%`, `{{…}}`), a variable's name
 * (`SMTP_PASSWORD`), a placeholder (`<password>`), or a YAML null or boolean.
 */
function isLiteral(value: string): boolean {
  return (
    value !== "" &&
    !/^\$\{?\w+\}?$/.test(value) &&
    !/^\$\{\w+(?::?-|(?:#|##|%|%%)[^}]*)\}$/.test(value) &&
    !/^%\{env:\w+\}%$/.test(value) &&
    !/^\{\{.*\}\}$/.test(value) &&
    !/^[A-Z_][A-Z0-9_]*$/.test(value) &&
    !/^<[^<>]*>$/.test(value) &&
    !/^(?:null|true|false|none|nil|~)$/i.test(value)
  );
}

/**
 * Whether a parsed field is a credential written out: its key names a credential
 * ({@link isCredentialName}) and its value is text that isn't a reference ({@link isLiteral}).
 * Catches what a line can't show, such as a value on the next line or in a block.
 */
export function isPasswordField(key: string, value: unknown): boolean {
  return (
    assignmentCredentialKind(key) !== undefined &&
    typeof value === "string" &&
    isLiteral(value.trim())
  );
}

/** The value a pattern match captured: its first capture that matched. */
function capturedValue(captures: readonly unknown[]): string {
  return captures.find((capture): capture is string => typeof capture === "string") ?? "";
}

/** Whether `text` already matches one of the specific token/key {@link SHAPES}. */
function matchesKnownShape(text: string): boolean {
  return SHAPES.some(({ pattern }) => text.search(pattern) >= 0);
}

/** Every secret-shaped string in `text`, once per shape and line, by line. */
export function findSecretShapes(text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const shapes = new Set<string>();
    for (const { shape, pattern } of SHAPES) {
      if (line.search(pattern) >= 0) shapes.add(shape);
    }
    for (const match of line.matchAll(URL_CREDENTIALS.pattern)) {
      if (isLiteral(capturedValue(match.slice(1)))) shapes.add(URL_CREDENTIALS.shape);
    }
    const isDockerEnv = DOCKERFILE_ENV_LINE.test(line);
    for (const { pattern, dockerfileEnvOnly, passwordOnly } of ASSIGNMENT_PATTERNS) {
      if (dockerfileEnvOnly && !isDockerEnv) continue;
      for (const match of line.matchAll(pattern)) {
        const key = match[1] ?? "";
        const kind = assignmentCredentialKind(key);
        if (kind === undefined || (passwordOnly && kind !== "password")) continue;
        const value = capturedValue(match.slice(2));
        if (isLiteral(value) && !matchesKnownShape(value)) {
          shapes.add(kind === "password" ? PASSWORD_SHAPE : CREDENTIAL_SHAPE);
        }
      }
    }
    for (const shape of shapes) findings.push({ shape, line: index + 1 });
  }
  return findings;
}

/** What {@link maskSecretShapes} puts in a secret's place; it reads as a placeholder. */
const MASK = "<secret>";

/**
 * `text` with every secret {@link findSecretShapes} would find replaced by `<secret>`: a whole
 * credential, or only the written-out value of a credential assignment or an address's login.
 */
export function maskSecretShapes(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      let masked = line;
      for (const { pattern } of SHAPES) masked = masked.replace(pattern, MASK);
      masked = masked.replace(URL_CREDENTIALS.pattern, (match: string, ...rest: unknown[]) => {
        const value = capturedValue(rest.slice(0, -2));
        if (!isLiteral(value)) return match;
        const at = match.lastIndexOf(value);
        return match.slice(0, at) + MASK + match.slice(at + value.length);
      });
      const isDockerEnv = DOCKERFILE_ENV_LINE.test(masked);
      for (const {
        pattern,
        dockerfileEnvOnly,
        passwordOnly,
        valueInLookahead,
      } of ASSIGNMENT_PATTERNS) {
        if (dockerfileEnvOnly && !isDockerEnv) continue;
        if (valueInLookahead) {
          const spans: [number, number][] = [];
          for (const match of masked.matchAll(pattern)) {
            const key = match[1] ?? "";
            const kind = assignmentCredentialKind(key);
            if (kind === undefined || (passwordOnly && kind !== "password")) continue;
            const value = capturedValue(match.slice(2));
            if (!isLiteral(value)) continue;
            const after = (match.index ?? 0) + match[0].length;
            const sep = /^[ \t]*,[ \t]*["']/.exec(masked.slice(after));
            if (sep === null) continue;
            const start = after + sep[0].length;
            spans.push([start, start + value.length]);
          }
          for (const [start, end] of spans.reverse()) {
            masked = masked.slice(0, start) + MASK + masked.slice(end);
          }
          continue;
        }
        masked = masked.replace(pattern, (match: string, ...rest: unknown[]) => {
          const key = typeof rest[0] === "string" ? rest[0] : "";
          const kind = assignmentCredentialKind(key);
          if (kind === undefined || (passwordOnly && kind !== "password")) return match;
          const value = capturedValue(rest.slice(1, -2));
          if (!isLiteral(value)) return match;
          const at = match.lastIndexOf(value);
          return match.slice(0, at) + MASK + match.slice(at + value.length);
        });
      }
      return masked;
    })
    .join("\n");
}
