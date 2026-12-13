import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { bytes, fixtureTemplate, fixtureTree } from "./__fixtures__/catalog";
import { FAKE_SECRET_KINDS, type FakeSecretKind, fakeSecret } from "./__fixtures__/fake-secrets";
import { findSecretShapes, isCredentialName, isPasswordField, maskSecretShapes } from "./secrets";
import { validateCatalog } from "./validate";

const SHAPE: Record<FakeSecretKind, RegExp> = {
  "private-key": /private key/,
  "github-token": /GitHub token/,
  "github-pat": /GitHub token/,
  "slack-token": /Slack token/,
  "slack-webhook": /Slack webhook/,
  "aws-access-key": /AWS access key/,
  "stripe-key": /Stripe secret key/,
  "sk-key": /`sk-` API key/,
  "password-assignment": /password/,
  "pgp-private-key": /private key/,
  "url-credentials": /credentials in a URL/,
  "gitlab-token": /GitLab token/,
  "google-api-key": /Google API key/,
  "npm-token": /npm token/,
};

/** Joins pieces at runtime, so no line of this file is an assignment the check would flag. */
const line = (...pieces: string[]) => pieces.join("");

describe("findSecretShapes", () => {
  it.each(FAKE_SECRET_KINDS)("finds a %s and names its shape, never its value", (kind) => {
    const secret = fakeSecret(kind);
    const findings = findSecretShapes(`first line\n${secret}\nlast line`);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.shape).toMatch(SHAPE[kind]);
    expect(findings[0]?.line).toBe(2);
    expect(JSON.stringify(findings)).not.toContain(secret.slice(4, 20));
  });

  it.each(FAKE_SECRET_KINDS.filter((kind) => kind !== "password-assignment"))(
    "finds a %s inside other text",
    (kind) => {
      expect(findSecretShapes(`token: "${fakeSecret(kind)}" # here`)).not.toEqual([]);
    },
  );

  it("finds every secret, one finding per shape and line", () => {
    const text = [
      fakeSecret("github-token", "a"),
      `${fakeSecret("github-token", "b")} ${fakeSecret("github-token", "c")}`,
      fakeSecret("aws-access-key"),
    ].join("\n");
    expect(findSecretShapes(text).map((finding) => finding.line)).toEqual([1, 2, 3]);
  });

  it("finds nothing in ordinary text", () => {
    const text = [
      "id: sample-app",
      `digest: sha256:${"0123456789abcdef".repeat(4)}`,
      "label: Administrator's password",
      "summary: Ask for a password at sign-up.",
      "scikit-learn and sk-learn are libraries",
      "homepage: https://example.org:8443/path?a=b",
      line("url: mysql://$", "{DB_USER}:$", "{DB_PASSWORD}@db:3306/app"),
      line("url: smtp://mailer:SMTP_", "PASSWORD@mail.example.com"),
    ].join("\n");
    expect(findSecretShapes(text)).toEqual([]);
  });

  describe("maskSecretShapes", () => {
    it.each(FAKE_SECRET_KINDS)("masks a %s and keeps the text around it", (kind) => {
      const secret = fakeSecret(kind);
      const masked = maskSecretShapes(`before\n${secret}\nafter`);
      expect(masked).not.toContain(secret.slice(4, 20));
      expect(masked).toMatch(/^before\n.*<secret>.*\n/);
      expect(masked).toMatch(/\nafter$/);
      expect(findSecretShapes(masked)).toEqual([]);
    });

    it("leaves text without a secret as it is", () => {
      const text = line("pass", "word: $", "{SMTP_PASSWORD} and sample-app");
      expect(maskSecretShapes(text)).toBe(text);
    });

    it("masks only a password's value, not its key", () => {
      expect(maskSecretShapes(line("DB_PASS", "WORD=", "pass", "word"))).toBe(
        line("DB_PASS", "WORD=<secret>"),
      );
    });
  });

  describe("password assignments", () => {
    const literal = ["hunter", "2-FAKE"].join("");

    it.each([
      ["an env line", line("DB_", "PASSWORD=", literal)],
      ["an exported env line", line("export SMTP_", "PASSWORD=", literal)],
      ["a Dockerfile ENV", line("ENV ADMIN_", "PASSWORD=", literal)],
      ["a YAML line", line("  pass", "word: ", literal)],
      ["a YAML list item", line("- pass", "word: ", literal)],
      ["a quoted YAML value", line("pass", 'word: "', literal, '"')],
      ["a JSON field", line('{"pass', 'word": "', literal, '"}')],
      ["a TOML value", line("smtp.pass", 'word = "', literal, '"')],
      ["a PHP array item", line("'pass", "word' => '", literal, "',")],
      ["a PHP variable", line("$pass", "word = '", literal, "';")],
      ["a PHP define", line("define('DB_PASS", "WORD', '", literal, "');")],
      [
        "a Python setdefault call",
        line('os.environ.setdefault("DB_PASS', 'WORD", "', literal, '")'),
      ],
      ["a setter function call", line("cfg.set('pass", "word', '", literal, "')")],
      ["a Dockerfile CMD exec array", line('CMD ["server", "--pass', 'word", "', literal, '"]')],
      [
        "a YAML command exec array",
        line('command: ["mysqld", "--admin-pass', 'word", "', literal, '"]'),
      ],
      [
        "a Dockerfile ENTRYPOINT exec array",
        line('ENTRYPOINT ["app", "--db-pass', 'word", "', literal, '", "--debug"]'),
      ],
      ["an argv list assignment", line('args = ["--pass', 'word", "', literal, '"]')],
      [
        "a Python subprocess.run argv list",
        line('subprocess.run(["app", "--pass', 'word", "', literal, '"])'),
      ],
      ["a command-line flag", line("app --admin-pass", "word=", literal, " --quiet")],
      ["a camel-case key", line("adminPass", "word: ", literal)],
      ["a passwd key", line("pass", "wd=", literal)],
      ["a passphrase key", line("SSH_PASS", "PHRASE=", literal)],
      ["a passfile key", line("db_pass", "file: ", literal)],
      ["a whole-word pw key", line("DB_", "PW=", literal)],
      ["a camel-case pw key", line("db", 'Pw: "', literal, '"')],
      ["a secret key", line("APP_", "SECRET=", literal)],
      ["a token key", line("auth_", 'token: "', literal, '"')],
      ["an api_key key", line("API_", "KEY=", literal)],
      ["a private_key key", line("private_", 'key: "', literal, '"')],
      ["a credential key", line("DB_", "CREDENTIAL=", literal)],
      ["a whole-word cred key", line("db_", "cred=", literal)],
      ["a value with dollar signs", line("pass", 'word: "pa$$w0rd"')],
      ["a value with a brace", line("pass", "word: hunt{er2")],
      ["a value with a reference inside", line("pass", "word: x$", "{SUFFIX}")],
      ["a Dockerfile ENV in its space form", line("ENV DB_PASS", "WORD ", literal)],
      ["a quoted Dockerfile ENV in its space form", line("ENV DB_PASS", 'WORD "', literal, '"')],
      ["a Dockerfile ENV after another pair", line("ENV A=1 DB_PASS", "WORD=", literal)],
    ])("finds a literal in %s", (_, text) => {
      expect(findSecretShapes(text)).toEqual([
        { shape: expect.stringMatching(/password|credential/), line: 1 },
      ]);
    });

    it.each([
      ["an env reference", line("DB_", "PASSWORD=$DB_SECRET")],
      ["a braced env reference", line("pass", "word: $", "{SMTP_PASSWORD}")],
      ["a quoted env reference", line("PASS", 'WORD="$', '{DB_PASSWORD}"')],
      ["a variable's name", line("pass", "word: SMTP_PASSWORD")],
      ["a quoted variable's name", line("'pass", "word' => 'SMTP_PASSWORD',")],
      ["a getenv call", line("'pass", "word' => getenv('DB_PASSWORD'),")],
      ["a define from getenv", line("define('DB_PASS", "WORD', getenv('DB_PASSWORD'));")],
      ["a Stalwart macro", line("pass", 'word = "%{env:SMTP_PASSWORD}%"')],
      ["an empty value", line("pass", 'word: ""')],
      ["a null", line("pass", "word: null")],
      ["a placeholder", line("pass", "word: <your-password>")],
      ["a key that only starts with password", line("pass", "word_file=/run/secrets/db")],
      ["a minimum length", line("pass", "word_min_length: 12")],
      ["code reading a property", line("const pass", "word = config.password;")],
      ["a YAML block", line("pass", "word: |")],
      ["a template reference", line("pass", 'word: "{{ vault.db }}"')],
      ["a Dockerfile ENV reference in its space form", line("ENV DB_PASS", "WORD $DB_SECRET")],
      ["a Dockerfile ARG without a default", line("ARG DB_PASS", "WORD")],
      ["a non-whole-word pw key", line("spawn=", literal)],
      ["a shell parameter trim", line('dbpass="$', '{creds#*:}"')],
      ["a bare schema key field", "- key: domain"],
      ["a non-credential key prefix in file scan", 'SSH_PUBLIC_KEY="ssh-ed25519 AAAA"'],
      ["a site key in file scan", 'TURNSTILE_SITE_KEY="0x4AAAAAA"'],
      ["a primary key in file scan", 'PRIMARY_KEY="id"'],
    ])("finds nothing in %s", (_, text) => {
      expect(findSecretShapes(text)).toEqual([]);
    });
  });

  describe("isCredentialName", () => {
    it.each([
      "password",
      "DB_PASSWORD",
      "passwd",
      "SMTP_PASSWD",
      "pass",
      "DB_PASS",
      "DBPASS",
      "passphrase",
      "SSH_PASSPHRASE",
      "passfile",
      "DB_PASSFILE",
      "pass-file",
      "pw",
      "PW",
      "DB_PW",
      "db-pw",
      "pw-file",
      "userPw",
      "adminPW",
      "pwFile",
      "secret",
      "APP_SECRET",
      "client-secret",
      "token",
      "GITHUB_TOKEN",
      "auth-token",
      "key",
      "APP_KEY",
      "API_KEY",
      "APIKEY",
      "private-key",
      "signing-key",
      "apiKey",
      "credential",
      "DB_CREDENTIAL",
      "app-credentials",
      "db-cred",
      "DB_CRED",
    ])("flags %s as a credential name", (name) => {
      expect(isCredentialName(name)).toBe(true);
    });

    it.each([
      "site-title",
      "ADMIN_EMAIL",
      "spawn",
      "SPAWN_RATE",
      "upward",
      "appworld",
      "stopwatch",
      "credit",
      "accredited",
      "monkey",
      "hotkey",
      "BYPASS_CACHE",
      "compass_dir",
      "surpass_limit",
      "trespass_mode",
    ])("leaves ordinary name %s alone", (name) => {
      expect(isCredentialName(name)).toBe(false);
    });

    it.each(["SSH_PUBLIC_KEY", "TURNSTILE_SITE_KEY", "PRIMARY_KEY"])(
      "fails closed on whole-word `key` name %s for settings while file scan requires a credential prefix",
      (name) => {
        expect(isCredentialName(name)).toBe(true);
        expect(findSecretShapes(`${name}="not-a-secret-prefix-value"`)).toEqual([]);
      },
    );

    it.each([
      ["password", "hunter2-FAKE"],
      ["passwd", "hunter2-FAKE"],
      ["passphrase", "hunter2-FAKE"],
      ["passfile", "/etc/secret"],
      ["db_pw", "hunter2-FAKE"],
      ["app_secret", "hunter2-FAKE"],
      ["auth_token", "hunter2-FAKE"],
      ["api_key", "hunter2-FAKE"],
      ["db_credential", "hunter2-FAKE"],
      ["db_cred", "hunter2-FAKE"],
    ])("isPasswordField catches literal YAML value under %s", (key, value) => {
      expect(isPasswordField(key, value)).toBe(true);
      expect(isPasswordField(key, "$ENV_VAR")).toBe(false);
    });

    it("masks every credential alias's literal value, keeping its key", () => {
      const value = ["hunter", "2-FAKE"].join("");
      expect(maskSecretShapes(`DB_PW=${value}`)).toBe("DB_PW=<secret>");
      expect(maskSecretShapes(`SSH_PASSPHRASE=${value}`)).toBe("SSH_PASSPHRASE=<secret>");
      expect(maskSecretShapes(`API_KEY=${value}`)).toBe("API_KEY=<secret>");
      expect(maskSecretShapes(`DB_CREDENTIAL=${value}`)).toBe("DB_CREDENTIAL=<secret>");
    });

    it.each([
      [
        line('CMD ["server", "--pass', 'word", "', "hunter", '2x"]'),
        line('CMD ["server", "--pass', 'word", "<secret>"]'),
      ],
      [
        line('command: ["mysqld", "--admin-pass', 'word", "', "hunter", '2x"]'),
        line('command: ["mysqld", "--admin-pass', 'word", "<secret>"]'),
      ],
      [
        line('ENTRYPOINT ["app", "--db-pass', 'word", "', "hunter", '2x", "--debug"]'),
        line('ENTRYPOINT ["app", "--db-pass', 'word", "<secret>", "--debug"]'),
      ],
      [
        line('args = ["--pass', 'word", "', "hunter", '2x"]'),
        line('args = ["--pass', 'word", "<secret>"]'),
      ],
      [
        line('subprocess.run(["app", "--pass', 'word", "', "hunter", '2x"])'),
        line('subprocess.run(["app", "--pass', 'word", "<secret>"])'),
      ],
      [
        line('CMD ["server", "--pass', 'word", "server"]'),
        line('CMD ["server", "--pass', 'word", "<secret>"]'),
      ],
    ])("masks list-item password without touching earlier tokens: %s", (input, expected) => {
      expect(maskSecretShapes(input)).toBe(expected);
      expect(findSecretShapes(maskSecretShapes(input))).toEqual([]);
    });
  });
});

/**
 * An Azure DevOps token's shape, built at runtime: `before` letters and digits, `AZDO`, then
 * `after` more. The real shape is 76 before and 4 after.
 */
function azureToken(before = 76, after = 4, marker = ["AZ", "DO"].join("")): string {
  const filler = (length: number) => `FAKE${"x7".repeat(length)}`.slice(0, length);
  return `${filler(before)}${marker}${filler(after)}`;
}

describe("Azure DevOps tokens", () => {
  it("finds one alone and inside other text, and masks it", () => {
    const token = azureToken();
    expect(token).toHaveLength(84);
    expect(findSecretShapes(token)).toEqual([{ shape: "an Azure DevOps token", line: 1 }]);
    expect(findSecretShapes(`token: "${token}" # here`)).toHaveLength(1);
    expect(maskSecretShapes(`pat=${token};`)).toBe("pat=<secret>;");
  });

  it.each([
    ["a character short", azureToken(75)],
    ["a character long", azureToken(77)],
    ["one more character after the marker", azureToken(76, 5)],
    ["the marker in lower case", azureToken(76, 4, "azdo")],
    ["another marker", azureToken(76, 4, "AZDX")],
  ])("finds nothing in %s", (_, text) => {
    expect(findSecretShapes(text)).toEqual([]);
  });

  it("refuses a template holding one, naming the field", async () => {
    const template = fixtureTemplate();
    template.settings[0].default = azureToken();
    const files = await fixtureTree();
    files.set("templates/sample-app/template.yaml", bytes(stringify(template)));
    const result = validateCatalog(files);
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.problems).toContainEqual({
      path: "templates/sample-app/template.yaml",
      message: expect.stringMatching(/^settings\[0\]\.default looks like an Azure DevOps token/),
    });
  });
});

/** A Bitbucket Cloud Access Token's shape, built at runtime: `ATCTT` + `len` base64url chars. */
function bitbucketToken(len = 32, prefix = ["AT", "CTT"].join("")): string {
  const filler = `FAKE${"x7_=".repeat(len)}`.slice(0, len);
  return `${prefix}${filler}`;
}

describe("Bitbucket Cloud tokens", () => {
  it("finds one alone and inside other text, and masks it", () => {
    const token = bitbucketToken();
    expect(findSecretShapes(token)).toEqual([{ shape: "a Bitbucket Cloud token", line: 1 }]);
    expect(findSecretShapes(`token: "${token}" # here`)).toHaveLength(1);
    expect(maskSecretShapes(`BITBUCKET_TOKEN=${token};`)).toBe("BITBUCKET_TOKEN=<secret>;");
  });

  it.each([
    ["too short", bitbucketToken(19)],
    ["preceded by a slash in base64", `abc/${bitbucketToken()}`],
    ["preceded by a plus in base64", `abc+${bitbucketToken()}`],
    ["retired/other prefix", bitbucketToken(32, "ATBBT")],
  ])("finds nothing in %s", (_, text) => {
    expect(findSecretShapes(text)).toEqual([]);
  });

  it("refuses a template holding one, naming the field", async () => {
    const template = fixtureTemplate();
    template.settings[0].default = bitbucketToken();
    const files = await fixtureTree();
    files.set("templates/sample-app/template.yaml", bytes(stringify(template)));
    const result = validateCatalog(files);
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.problems).toContainEqual({
      path: "templates/sample-app/template.yaml",
      message: expect.stringMatching(/^settings\[0\]\.default looks like a Bitbucket Cloud token/),
    });
  });
});
