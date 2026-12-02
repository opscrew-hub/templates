import { describe, expect, it } from "vitest";
import { fixtureTemplate } from "./__fixtures__/catalog";
import { GenerationInputsSchema, inputsSchemaFor } from "./inputs";
import { type Template, TemplateSchema } from "./template";

const template: Template = TemplateSchema.parse(fixtureTemplate());

function inputs(settings: Record<string, unknown> = {}) {
  return {
    domain: "app.example.com",
    settings: { "admin-email": "admin@example.com", ...settings },
  } as { domain?: string; settings: Record<string, unknown>; smtp?: unknown };
}

function problems(value: unknown, against: Template = template): string[] {
  const result = inputsSchemaFor(against).safeParse(value);
  return result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

describe("GenerationInputsSchema", () => {
  it("takes a domain, settings and SMTP settings", () => {
    const value = {
      domain: "app.example.com",
      settings: { theme: "dark", "page-size": 20, "open-signup": true },
      smtp: { host: "smtp.example.com", port: 465, tls: "implicit", from: "a@example.com" },
    };
    expect(GenerationInputsSchema.parse(value)).toEqual(value);
  });

  it.each(["App.Example.com", "example", "https://app.example.com"])(
    "refuses the domain %s",
    (domain) => {
      expect(GenerationInputsSchema.safeParse({ domain, settings: {} }).success).toBe(false);
    },
  );

  it("refuses inputs without settings", () => {
    expect(GenerationInputsSchema.safeParse({ domain: "app.example.com" }).success).toBe(false);
  });

  it("refuses a field it doesn't know", () => {
    expect(GenerationInputsSchema.safeParse({ settings: {}, secrets: {} }).success).toBe(false);
  });

  it("refuses SMTP settings with TLS none and a login", () => {
    const smtp = {
      host: "smtp.example.com",
      port: 25,
      tls: "none",
      from: "a@example.com",
      login: { username: "a" },
    };
    expect(GenerationInputsSchema.safeParse({ settings: {}, smtp }).success).toBe(false);
  });
});

describe("inputsSchemaFor", () => {
  it("takes inputs that fit the template, defaults and fills standing in", () => {
    expect(problems(inputs())).toEqual([]);
  });

  it("takes a value of each type", () => {
    const value = inputs({
      "site-title": "Notes",
      "site-url": "https://notes.example.com",
      "page-size": 25,
      "open-signup": true,
      "cdn-host": "cdn.example.com",
      theme: "dark",
    });
    expect(problems(value)).toEqual([]);
  });

  it("refuses a setting key the template lacks", () => {
    expect(problems(inputs({ colour: "blue" }))).toEqual([
      expect.stringMatching(/^settings\.colour: .*not one of this template's settings/),
    ]);
  });

  it.each([
    ["site-title", 12],
    ["page-size", "25"],
    ["open-signup", "yes"],
    ["admin-email", "admin"],
    ["cdn-host", "cdn example"],
    ["theme", 1],
  ])("refuses a value of the wrong type for %s", (key, value) => {
    expect(problems(inputs({ [key]: value }))).toEqual([
      expect.stringMatching(new RegExp(`^settings\\.${key}: must be`)),
    ]);
  });

  it.each([
    ["a line break", "My\nsite"],
    ["a carriage return", "My\rsite"],
    ["an escape character", "My\u001bsite"],
    ["4097 characters", "x".repeat(4097)],
  ])("refuses a value with %s", (_, value) => {
    expect(problems(inputs({ "site-title": value }))).toEqual([
      expect.stringMatching(/^settings\.site-title: /),
    ]);
  });

  it("refuses an enum value outside its values", () => {
    expect(problems(inputs({ theme: "blue" }))).toEqual([
      expect.stringMatching(/^settings\.theme: must be one of: light, dark/),
    ]);
  });

  it("refuses a required setting missing without a default or fill", () => {
    const value = inputs();
    delete value.settings["admin-email"];
    expect(problems(value)).toEqual([expect.stringMatching(/^settings\.admin-email: .*required/)]);
  });

  it("refuses a required setting to fill from the domain when there is no domain", () => {
    const value = inputs();
    delete value.domain;
    expect(problems(value)).toEqual([expect.stringMatching(/^settings\.site-url: .*domain/)]);
  });

  it("takes a missing setting that isn't required", () => {
    const t = structuredClone(template);
    t.settings = t.settings?.filter((setting) => setting.key === "cdn-host");
    expect(problems({ settings: {} }, t)).toEqual([]);
  });

  it("reports every problem, not the first only", () => {
    const value = inputs({ colour: "blue", theme: "blue" });
    delete value.settings["admin-email"];
    expect(problems(value)).toHaveLength(3);
  });

  it("still applies the base schema", () => {
    expect(problems({ ...inputs(), domain: "Bad Domain" })).toEqual([
      expect.stringMatching(/^domain: /),
    ]);
  });
});

describe("inputsSchemaFor: SMTP", () => {
  const smtp = { host: "smtp.example.com", port: 587, tls: "starttls", from: "site@example.com" };

  it("takes SMTP settings with a login for a template that takes both", () => {
    expect(problems({ ...inputs(), smtp: { ...smtp, login: { username: "site" } } })).toEqual([]);
  });

  it("takes no SMTP settings for a template whose need is optional", () => {
    expect(problems(inputs())).toEqual([]);
  });

  it("refuses SMTP settings for a template that takes no SMTP", () => {
    const t = structuredClone(template);
    delete t.smtp;
    expect(problems({ ...inputs(), smtp }, t)).toEqual([
      expect.stringMatching(/^smtp: .*sends no mail through SMTP; remove/),
    ]);
  });

  it("refuses an SMTP login for a template whose app takes none", () => {
    const t = structuredClone(template);
    if (t.smtp === undefined) throw new Error("the fixture takes SMTP");
    delete t.smtp.env.username;
    delete t.smtp.env.password;
    expect(problems({ ...inputs(), smtp: { ...smtp, login: { username: "site" } } }, t)).toEqual([
      expect.stringMatching(/^smtp\.login: .*takes no SMTP login; remove/),
    ]);
  });

  it("refuses missing SMTP settings for a template whose need is required", () => {
    const t = structuredClone(template);
    if (t.smtp === undefined) throw new Error("the fixture takes SMTP");
    t.smtp.need = "required";
    expect(problems(inputs(), t)).toEqual([
      expect.stringMatching(/^smtp: is required: Sample app can't run without an SMTP server/),
    ]);
    expect(problems({ ...inputs(), smtp }, t)).toEqual([]);
  });
});

describe("inputsSchemaFor: storage", () => {
  function withStorage(workdir: string, ...paths: string[]): Template {
    const t = structuredClone(template);
    t.workdir = workdir;
    t.storage = paths.map((path) => ({ path, purpose: "Data." }));
    return t;
  }

  it.each([
    ["/srv/app", "/srv/app/data"],
    ["/srv/app", "/srv/app/data/uploads/"],
    ["/srv/app/", "/srv/app//data"],
    ["/", "/data"],
  ])("takes a folder inside the working folder (%s, %s)", (workdir, path) => {
    expect(problems(inputs(), withStorage(workdir, path))).toEqual([]);
  });

  it.each([
    ["/srv/app", "/srv/application/data"],
    ["/srv/app", "/var/lib/app"],
    ["/srv/app", "/srv/app"],
    ["/srv/app", "/srv"],
    ["/", "/"],
  ])("refuses a folder outside the working folder (%s, %s)", (workdir, path) => {
    expect(problems(inputs(), withStorage(workdir, path))).toEqual([
      expect.stringMatching(/^: the template's `storage\[0\]\.path` .* isn't inside its `workdir`/),
    ]);
  });

  it("names every folder outside, by its index", () => {
    expect(
      problems(inputs(), withStorage("/srv/app", "/srv/app/data", "/var/a", "/var/b")),
    ).toEqual([
      expect.stringMatching(/storage\[1\]\.path/),
      expect.stringMatching(/storage\[2\]\.path/),
    ]);
  });
});
