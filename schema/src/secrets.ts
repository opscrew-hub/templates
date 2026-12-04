/**
 * Secret-shaped strings, which no template field or file may hold: a template carries secrets only
 * as the names of variables the vault fills. A small list of well-known shapes; the control plane's
 * loader runs its own redactor over every string as a second check.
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

/** A key naming a password: `password`, `DB_PASSWORD`, `smtp.password`, `adminPasswd`. */
const KEY = "[A-Za-z0-9_.-]*(?:password|passwd)";

/** A bare value: no quotes, spaces or YAML block markers. */
const BARE = `[^\\s"'#;,|>]+`;

/**
 * Shapes made of a name and a value, which count only when the value is written out
 * ({@link isLiteral}). Each pattern's first capture that matched is the value.
 */
const VALUE_SHAPES: readonly { shape: string; pattern: RegExp }[] = [
  // A quoted value: `password: "<value>"`, `'password' => '<value>'`, `define('DB_PASSWORD', '<value>')`.
  {
    shape: PASSWORD_SHAPE,
    pattern: new RegExp(
      `(?<![A-Za-z0-9_])${KEY}["']?[ \\t]*(?:=>|:=|=|:|,)[ \\t]*(?:"([^"]*)"|'([^']*)')`,
      "gi",
    ),
  },
  // A bare value: a line `PASSWORD=<value>`, `export …`, `password: <value>`, or `--password=<value>`.
  {
    shape: PASSWORD_SHAPE,
    pattern: new RegExp(
      `(?:^[ \\t]*(?:(?:export|env|arg)[ \\t]+|-[ \\t]+)?|--)${KEY}[ \\t]*[:=][ \\t]*(${BARE})(?=\\s|$)`,
      "gi",
    ),
  },
  // A Dockerfile ENV or ARG: `ENV DB_PASSWORD <value>`, `ENV A=1 DB_PASSWORD=<value>`.
  {
    shape: PASSWORD_SHAPE,
    pattern: new RegExp(
      `^[ \\t]*(?:env|arg)[ \\t]+(?:.*?[ \\t])?${KEY}(?:[ \\t]*=[ \\t]*|[ \\t]+)(?:"([^"]*)"|'([^']*)'|(${BARE}))(?=\\s|$)`,
      "gi",
    ),
  },
  // Credentials in an address: `https://user:<value>@host`.
  {
    shape: "credentials in a URL",
    pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:([^\s@/]+)@/gi,
  },
];

/**
 * Whether a password's value is written out: not empty, not entirely one reference (`$VAR`,
 * `${VAR}`, `%{env:VAR}%`, `{{…}}`), a variable's name (`SMTP_PASSWORD`), a placeholder
 * (`<password>`), or a YAML null or boolean.
 */
function isLiteral(value: string): boolean {
  return (
    value !== "" &&
    !/^\$\{?\w+\}?$/.test(value) &&
    !/^%\{env:\w+\}%$/.test(value) &&
    !/^\{\{.*\}\}$/.test(value) &&
    !/^[A-Z_][A-Z0-9_]*$/.test(value) &&
    !/^<[^<>]*>$/.test(value) &&
    !/^(?:null|true|false|none|nil|~)$/i.test(value)
  );
}

/** A parsed key naming a password, such as `password` or `dbPasswd`. */
const PASSWORD_KEY = /pass(?:word|wd)$/i;

/**
 * Whether a parsed field is a password written out: its key names a password and its value is
 * text that isn't a reference ({@link isLiteral}). Catches what a line can't show, such as a value
 * on the next line or in a block.
 */
export function isPasswordField(key: string, value: unknown): boolean {
  return PASSWORD_KEY.test(key) && typeof value === "string" && isLiteral(value.trim());
}

/** The value a {@link VALUE_SHAPES} match captured: its first capture that matched. */
function capturedValue(captures: readonly unknown[]): string {
  return captures.find((capture): capture is string => typeof capture === "string") ?? "";
}

/** Every secret-shaped string in `text`, once per shape and line, by line. */
export function findSecretShapes(text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const shapes = new Set<string>();
    for (const { shape, pattern } of SHAPES) {
      if (line.search(pattern) >= 0) shapes.add(shape);
    }
    for (const { shape, pattern } of VALUE_SHAPES) {
      for (const match of line.matchAll(pattern)) {
        if (isLiteral(capturedValue(match.slice(1)))) shapes.add(shape);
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
 * credential, or only the written-out value of a password or an address's login.
 */
export function maskSecretShapes(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      let masked = line;
      for (const { pattern } of SHAPES) masked = masked.replace(pattern, MASK);
      for (const { pattern } of VALUE_SHAPES) {
        masked = masked.replace(pattern, (match: string, ...rest: unknown[]) => {
          const value = capturedValue(rest.slice(0, -2));
          if (!isLiteral(value)) return match;
          const at = match.lastIndexOf(value);
          return match.slice(0, at) + MASK + match.slice(at + value.length);
        });
      }
      return masked;
    })
    .join("\n");
}
