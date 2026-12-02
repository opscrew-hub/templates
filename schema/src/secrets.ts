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
  { shape: "a private key", pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/ },
  {
    shape: "a GitHub token",
    pattern: /\b(?:gh[opsur]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/,
  },
  { shape: "a Slack token", pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/ },
  {
    shape: "a Slack webhook address",
    pattern: /https:\/\/hooks\.slack\.com\/services\/T[A-Za-z0-9]+\/B[A-Za-z0-9]+\/[A-Za-z0-9]+/,
  },
  { shape: "an AWS access key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { shape: "a Stripe secret key", pattern: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{10,}/ },
  // A run of 20 letters and digits keeps out hyphenated words such as `sk-learn`.
  { shape: "an `sk-` API key", pattern: /\bsk-[A-Za-z0-9_-]*[A-Za-z0-9]{20}/ },
];

const PASSWORD_SHAPE = "a password assignment";

/** A key naming a password: `password`, `DB_PASSWORD`, `smtp.password`, `adminPasswd`. */
const KEY = "[A-Za-z0-9_.-]*(?:password|passwd)";

/**
 * A quoted value after a password's key: `password: "<value>"`, `'password' => '<value>'`,
 * `define('DB_PASSWORD', '<value>')`.
 */
const QUOTED_ASSIGNMENT = new RegExp(
  `(?<![A-Za-z0-9_])${KEY}["']?[ \\t]*(?:=>|:=|=|:|,)[ \\t]*(?:"([^"]*)"|'([^']*)')`,
  "gi",
);

/**
 * A bare value: a line `PASSWORD=<value>`, `export …`, `ENV …`, `password: <value>`, or a flag
 * `--password=<value>`.
 */
const BARE_ASSIGNMENT = new RegExp(
  `(?:^[ \\t]*(?:(?:export|env|arg)[ \\t]+|-[ \\t]+)?|--)${KEY}[ \\t]*[:=][ \\t]*([^\\s"'#;,|>]+)(?=\\s|$)`,
  "gi",
);

/**
 * Whether a password's value is written out: not empty, not a reference (`$VAR`, `${VAR}`,
 * `%{env:VAR}%`, `{{…}}`), not a variable's name (`SMTP_PASSWORD`), a placeholder (`<password>`) or
 * a YAML null or boolean.
 */
function isLiteral(value: string): boolean {
  return (
    value !== "" &&
    !/[$%{]/.test(value) &&
    !/^[A-Z_][A-Z0-9_]*$/.test(value) &&
    !value.startsWith("<") &&
    !/^(?:null|true|false|none|nil|~)$/i.test(value)
  );
}

/** Every secret-shaped string in `text`, once per shape and line, by line. */
export function findSecretShapes(text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const shapes = new Set<string>();
    for (const { shape, pattern } of SHAPES) {
      if (pattern.test(line)) shapes.add(shape);
    }
    for (const assignment of [QUOTED_ASSIGNMENT, BARE_ASSIGNMENT]) {
      for (const match of line.matchAll(assignment)) {
        if (isLiteral(match[1] ?? match[2] ?? "")) shapes.add(PASSWORD_SHAPE);
      }
    }
    for (const shape of shapes) findings.push({ shape, line: index + 1 });
  }
  return findings;
}
