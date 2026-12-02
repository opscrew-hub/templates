import { describe, expect, it } from "vitest";
import { FAKE_SECRET_KINDS, type FakeSecretKind, fakeSecret } from "./__fixtures__/fake-secrets";
import { findSecretShapes } from "./secrets";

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
    ].join("\n");
    expect(findSecretShapes(text)).toEqual([]);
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
      ["a command-line flag", line("app --admin-pass", "word=", literal, " --quiet")],
      ["a camel-case key", line("adminPass", "word: ", literal)],
      ["a passwd key", line("pass", "wd=", literal)],
    ])("finds a literal in %s", (_, text) => {
      expect(findSecretShapes(text)).toEqual([
        { shape: expect.stringMatching(/password/), line: 1 },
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
    ])("finds nothing in %s", (_, text) => {
      expect(findSecretShapes(text)).toEqual([]);
    });
  });
});
