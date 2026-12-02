import { describe, expect, it } from "vitest";
import { plainTextProblem, SmtpSettingsSchema, SmtpUseSchema } from "./smtp";

function use() {
  return {
    need: "required",
    env: {
      host: "SMTP_HOST",
      port: "SMTP_PORT",
      tls: "SMTP_SECURE",
      from: "MAIL_FROM",
      username: "SMTP_USER",
      password: "SMTP_PASSWORD",
    } as Record<string, string>,
    tlsValues: { starttls: "tls", implicit: "ssl", none: "" },
  };
}

function settings() {
  return {
    host: "smtp.example.com",
    port: 587,
    tls: "starttls",
    from: "site@example.com",
    login: { username: "site@example.com" },
  } as Record<string, unknown>;
}

function messages(result: { success: boolean; error?: { issues: { message: string }[] } }) {
  return result.error?.issues.map((issue) => issue.message).join("\n") ?? "";
}

describe("SmtpUseSchema", () => {
  it("takes a template's SMTP mapping, an empty TLS value included", () => {
    expect(SmtpUseSchema.parse(use())).toEqual(use());
  });

  it("takes a mapping without a login", () => {
    const value = use();
    delete value.env.username;
    delete value.env.password;
    expect(SmtpUseSchema.safeParse(value).success).toBe(true);
  });

  it.each(["host", "port", "tls", "from"])("refuses a mapping without env.%s", (field) => {
    const value = use();
    delete value.env[field];
    const result = SmtpUseSchema.safeParse(value);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["env", field]);
  });

  it("refuses a password without a username", () => {
    const value = use();
    delete value.env.username;
    const result = SmtpUseSchema.safeParse(value);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["env", "password"]);
    expect(messages(result)).toMatch(/username/);
  });

  it("refuses a variable name the core refuses", () => {
    const value = use();
    value.env.host = "SMTP-HOST";
    expect(SmtpUseSchema.safeParse(value).success).toBe(false);
  });

  it("refuses a need other than required or optional", () => {
    expect(SmtpUseSchema.safeParse({ ...use(), need: "none" }).success).toBe(false);
  });
});

describe("SmtpSettingsSchema", () => {
  it("takes a relay with a login", () => {
    expect(SmtpSettingsSchema.parse(settings())).toEqual(settings());
  });

  it("takes TLS none without a login", () => {
    const value: Record<string, unknown> = { ...settings(), tls: "none", port: 25 };
    delete value.login;
    expect(SmtpSettingsSchema.safeParse(value).success).toBe(true);
  });

  it("refuses TLS none with a login: the password would cross the network in the clear", () => {
    const result = SmtpSettingsSchema.safeParse({ ...settings(), tls: "none" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["login"]);
    expect(messages(result)).toMatch(/starttls/);
  });

  it.each([
    ["host", "smtp example"],
    ["port", 0],
    ["port", 70000],
    ["tls", "ssl"],
    ["from", "not an address"],
  ])("refuses a bad %s", (field, value) => {
    expect(SmtpSettingsSchema.safeParse({ ...settings(), [field]: value }).success).toBe(false);
  });

  it("refuses a password among the inputs: it comes from the vault", () => {
    const value = {
      ...settings(),
      login: { username: "site", password: ["hunter", "2"].join("") },
    };
    expect(SmtpSettingsSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    ["a line break", "site\nuser"],
    ["a NUL", "site\u0000"],
    ["4097 characters", "x".repeat(4097)],
  ])("refuses a username with %s", (_, username) => {
    const result = SmtpSettingsSchema.safeParse({ ...settings(), login: { username } });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["login", "username"]);
  });
});

describe("plainTextProblem", () => {
  it("takes one line of text, emoji included", () => {
    expect(plainTextProblem("Team notes 📝")).toBeUndefined();
  });

  it("refuses control characters and half of a character pair", () => {
    expect(plainTextProblem("a\nb")).toContain("control characters");
    expect(plainTextProblem(`a${String.fromCharCode(0)}b`)).toContain("control characters");
    expect(plainTextProblem(`Team ${String.fromCharCode(0xd800)} notes`)).toContain(
      "character pair",
    );
    expect(plainTextProblem(`${String.fromCharCode(0xdc00)}`)).toContain("character pair");
  });
});
