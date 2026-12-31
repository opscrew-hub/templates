import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  CORE_TAG,
  coreCheck,
  LATEST_CORE,
  LINUXGSM_CORE,
  NEXT_CORE,
} from "../../scripts/core-check";
import { readTree } from "../../scripts/read-tree";
import { fixtureTree } from "./__fixtures__/catalog";
import {
  blockers,
  CORE_DEPLOYS,
  declaredApp,
  type Generation,
  type GenerationResult,
  generate,
  PUBLIC_PORTS_REFUSED_ON,
  sha256Hex,
} from "./generate";
import type { GenerationInputs } from "./inputs";
import { type Template, TemplateSchema } from "./template";
import { type CatalogEntry, validateCatalog } from "./validate";

const APP =
  "example.org/sample/app@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const BUILDER =
  "example.org/sample/builder@sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
const CATALOG = { commit: "0123456789abcdef0123456789abcdef01234567" };

let template: Template;
let files: Record<string, string>;
let sampleInputs: GenerationInputs;

beforeAll(async () => {
  const result = validateCatalog(await fixtureTree());
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  const [entry] = result.templates;
  if (entry === undefined) throw new Error("the fixture catalog has a template");
  ({ template, files, sampleInputs } = entry);
});

/** A copy of the fixture template for a test to change. */
function changed(change: (t: Template) => void): Template {
  const t = structuredClone(template);
  change(t);
  return t;
}

function ok(result: GenerationResult): Generation {
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.generation;
}

function run(
  t: Template = template,
  inputs: unknown = sampleInputs,
  starter: Record<string, string> = files,
): Generation {
  return ok(generate(t, starter, inputs, CATALOG));
}

function envOf(generation: Generation, name: string) {
  return declaredApp(generation.declared).app.env.find((entry) => entry.name === name);
}

describe("generate: the starter files", () => {
  it("replaces each image placeholder with the image's repository and digest", () => {
    const { files: out } = run();
    expect(out.Dockerfile).toBe(
      [
        `FROM ${BUILDER} AS build`,
        "COPY config.php /build/config.php",
        "",
        `FROM ${APP}`,
        "WORKDIR /srv/app",
        "COPY --from=build /build/config.php /srv/app/config.php",
        "",
      ].join("\n"),
    );
    expect(Object.values(out).join("\n")).not.toContain("{{");
  });

  it("copies the other starter files as they are", () => {
    expect(run().files["config.php"]).toBe(files["config.php"]);
  });

  it("gives a template without its own Dockerfile one that runs its app image in its workdir", () => {
    const out = run(template, sampleInputs, { "config.php": "<?php\n" }).files;
    expect(out).toEqual({
      Dockerfile: `FROM ${APP}\nWORKDIR /srv/app\n`,
      "config.php": "<?php\n",
      "opscrew/declared.yaml": expect.any(String),
    });
  });

  it("writes LF line ends", () => {
    const out = run(template, sampleInputs, { Dockerfile: "FROM {{image:app}}\r\nUSER 1000\r\n" });
    expect(out.files.Dockerfile).toBe(`FROM ${APP}\nUSER 1000\n`);
  });

  it("lists the files in path order", () => {
    const out = run(template, sampleInputs, { "z.txt": "z\n", "a/b.txt": "b\n" }).files;
    expect(Object.keys(out)).toEqual(["Dockerfile", "a/b.txt", "opscrew/declared.yaml", "z.txt"]);
  });
});

describe("generate: the declared app", () => {
  it("is the core's declared app, schema version 1", () => {
    expect(run().declared.schemaVersion).toBe(1);
  });

  it("holds no field that the core's design sets", () => {
    const keys = new Set<string>();
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value !== null && typeof value === "object") {
        for (const [key, inner] of Object.entries(value)) {
          keys.add(key);
          walk(inner);
        }
      }
    };
    walk(run().declared);
    for (const key of ["chosen", "reason", "workdir", "source", "licence", "version", "target"]) {
      expect(keys, key).not.toContain(key);
    }
  });

  it("writes it as opscrew/declared.yaml, its keys in the core's order, with LF line ends", () => {
    const generation = run();
    const text = generation.files["opscrew/declared.yaml"] ?? "";
    expect(parse(text)).toEqual(generation.declared);
    expect(text).not.toContain("\r");
    expect(text).toBe(
      [
        "schemaVersion: 1",
        "app:",
        "  port: 8080",
        "  healthPath: /health",
        "  releaseCommand: php migrate.php",
        "  memoryMb: 1024",
        "  maxBodyMb: 64",
        "  env:",
        ...[
          ["SITE_TITLE", false],
          ["SITE_URL", false],
          ["PAGE_SIZE", false],
          ["OPEN_SIGNUP", false],
          ["ADMIN_EMAIL", false],
          ["CDN_HOST", false, true],
          ["THEME", false],
          ["APP_KEY", true],
          ["API_TOKEN", true],
          ["SMTP_HOST", false],
          ["SMTP_PORT", false],
          ["SMTP_SECURE", false],
          ["MAIL_FROM", false],
          ["SMTP_USER", true, true],
          ["SMTP_PASSWORD", true, true],
        ].flatMap(([name, secret, optional]) => [
          `    - name: ${name}`,
          `      secret: ${secret}`,
          ...(optional ? ["      optional: true"] : []),
        ]),
        "  build:",
        "    builder: own-dockerfile",
        "    runtime:",
        "      language: other",
        "    probe: none",
        "processes:",
        "  workers:",
        "    - name: queue",
        "      command: php worker.php",
        "      memoryMb: 256",
        "services:",
        "  - kind: mariadb",
        "    memoryMb: 512",
        "storage:",
        "  files:",
        "    dir: data",
        "",
      ].join("\n"),
    );
  });

  it("writes a long command on one line", () => {
    const command = `php ${"x".repeat(120)}.php`;
    const t = changed((t) => {
      t.releaseCommand = command;
    });
    expect(run(t).files["opscrew/declared.yaml"]).toContain(`  releaseCommand: ${command}\n`);
  });
});

describe("generate: the declared app's web process", () => {
  it("maps `web` to the app's port, health route and body limit", () => {
    const { app } = run().declared;
    expect([app?.port, app?.healthPath, app?.maxBodyMb]).toEqual([8080, "/health", 64]);
  });

  it("leaves the body limit to the core when the template sets none", () => {
    const t = changed((t) => {
      if (t.web !== undefined) delete t.web.maxBodyMb;
    });
    expect(declaredApp(run(t).declared).app).not.toHaveProperty("maxBodyMb");
  });

  it("gives the app the recommended memory", () => {
    expect(declaredApp(run().declared).app.memoryMb).toBe(1024);
  });

  it("builds from the starter Dockerfile, whose last stage's WORKDIR gives the core the workdir", () => {
    expect(declaredApp(run().declared).app.build).toEqual({
      builder: "own-dockerfile",
      runtime: { language: "other" },
      probe: "none",
    });
  });

  it("maps the release command", () => {
    expect(declaredApp(run().declared).app.releaseCommand).toBe("php migrate.php");
    const t = changed((t) => {
      delete t.releaseCommand;
    });
    expect(declaredApp(run(t).declared).app).not.toHaveProperty("releaseCommand");
  });
});

describe("generate: the variables", () => {
  it("lists each setting's variable, not secret", () => {
    const generation = run();
    for (const name of ["SITE_TITLE", "SITE_URL", "PAGE_SIZE", "OPEN_SIGNUP", "ADMIN_EMAIL"]) {
      expect(envOf(generation, name)).toEqual({ name, secret: false });
    }
  });

  it("marks a setting without a value optional, so provision may leave it unset", () => {
    const generation = run();
    expect(envOf(generation, "CDN_HOST")).toEqual({
      name: "CDN_HOST",
      secret: false,
      optional: true,
    });
    expect(generation.variables).not.toHaveProperty("CDN_HOST");
  });

  it("gives each setting its value: given, filled from the domain, or its default", () => {
    const generation = run(template, {
      ...sampleInputs,
      settings: { ...sampleInputs.settings, "page-size": 25, "open-signup": true },
    });
    expect(generation.variables).toMatchObject({
      SITE_TITLE: "My site",
      SITE_URL: "https://app.example.com",
      PAGE_SIZE: "25",
      OPEN_SIGNUP: "true",
      ADMIN_EMAIL: "admin@example.com",
      THEME: "dark",
    });
  });

  it("fills a `domain` setting with the domain as it is, and prefers a fill to a default", () => {
    const t = changed((t) => {
      t.settings?.push({
        key: "host",
        label: "Host",
        env: "APP_HOST",
        type: "hostname",
        default: "localhost",
        fill: "domain",
        required: true,
      });
    });
    expect(run(t).variables.APP_HOST).toBe("app.example.com");
    const { domain: _, ...withoutDomain } = sampleInputs;
    const generation = run(t, {
      ...withoutDomain,
      settings: { ...withoutDomain.settings, "site-url": "https://x.example.com" },
    });
    expect(generation.variables.APP_HOST).toBe("localhost");
  });

  it("fills a `mail-domain` setting from a mail server's name, and asks for it from another", () => {
    const t = changed((t) => {
      t.settings?.push({
        key: "mail-domain",
        label: "Mail domain",
        env: "MAIL_DOMAIN",
        type: "hostname",
        fill: "mail-domain",
        required: true,
      });
    });
    for (const [domain, mailDomain] of [
      ["mail.example.com", "example.com"],
      ["mx.example.co.uk", "example.co.uk"],
      ["smtp.eu.example.com", "eu.example.com"],
    ]) {
      expect(run(t, { ...sampleInputs, domain }).variables.MAIL_DOMAIN).toBe(mailDomain);
    }
    for (const domain of ["box.example.com", "mail.com"]) {
      const result = generate(t, files, { ...sampleInputs, domain }, CATALOG);
      expect(result).toMatchObject({
        ok: false,
        problems: [
          { path: "settings.mail-domain", message: expect.stringMatching(/^is required/) },
        ],
      });
    }
  });

  it("never fills what the dashboard knows of the member: its default stands, or it is asked", () => {
    const t = changed((t) => {
      const setting = { label: "x", type: "string", required: true } as const;
      t.settings?.push(
        { ...setting, key: "owner", env: "APP_OWNER", fill: "name", default: "Admin" },
        { ...setting, key: "zone", env: "APP_ZONE", fill: "timezone", default: "UTC" },
      );
    });
    expect(run(t).variables).toMatchObject({ APP_OWNER: "Admin", APP_ZONE: "UTC" });
  });

  it("never fills the dashboard's address from the domain: it is the value given", () => {
    const t = changed((t) => {
      t.settings?.push({
        key: "dashboard-url",
        label: "The dashboard's address",
        env: "DASHBOARD_URL",
        type: "string",
        fill: "dashboard",
        required: false,
      });
    });
    expect(run(t).variables).not.toHaveProperty("DASHBOARD_URL");
    const settings = { ...sampleInputs.settings, "dashboard-url": "https://dashboard.example.com" };
    expect(run(t, { ...sampleInputs, settings }).variables.DASHBOARD_URL).toBe(
      "https://dashboard.example.com",
    );
  });

  it("lists each secret's variable as a secret, with no value", () => {
    const generation = run();
    expect(envOf(generation, "APP_KEY")).toEqual({
      name: "APP_KEY",
      secret: true,
    });
    expect(envOf(generation, "API_TOKEN")).toEqual({
      name: "API_TOKEN",
      secret: true,
    });
    expect(generation.variables).not.toHaveProperty("APP_KEY");
    expect(generation.variables).not.toHaveProperty("API_TOKEN");
  });

  it("lists an optional secret the member gives as optional, and only that one", () => {
    // No secret of the fixture's template is optional, so its only optional secrets are the SMTP
    // login's, and its hash stays as it was.
    expect(declaredApp(run().declared).app.env.filter((v) => v.secret && v.optional)).toEqual([
      { name: "SMTP_USER", secret: true, optional: true },
      { name: "SMTP_PASSWORD", secret: true, optional: true },
    ]);
    const t = changed((t) => {
      for (const secret of t.secrets ?? []) {
        if (secret.env === "API_TOKEN") secret.optional = true;
      }
    });
    const generation = run(t);
    expect(envOf(generation, "API_TOKEN")).toEqual({
      name: "API_TOKEN",
      secret: true,
      optional: true,
    });
    expect(envOf(generation, "APP_KEY")).toEqual({ name: "APP_KEY", secret: true });
    expect(generation.variables).not.toHaveProperty("API_TOKEN");
    expect(generation.files["opscrew/declared.yaml"]).toContain(
      "    - name: API_TOKEN\n      secret: true\n      optional: true\n",
    );
    expect(generation.sha256).not.toBe(run().sha256);
  });

  it("names the secrets OpsCrew generates, sorted, outside the declared app and in the hash", () => {
    expect(run().generatedSecrets).toEqual(["APP_KEY"]);
    const t = changed((t) => {
      for (const secret of t.secrets ?? []) secret.source = "generated";
    });
    const generation = run(t);
    expect(generation.generatedSecrets).toEqual(["API_TOKEN", "APP_KEY"]);
    expect(generation.declared).toEqual(run().declared);
    expect(generation.sha256).not.toBe(run().sha256);
  });

  it("names the agents' tokens with their modules, sorted, outside the generated secrets and the declared app", () => {
    // None in the fixture: its output keeps no such key, so its hash stays as it was.
    expect(run()).not.toHaveProperty("agentSecrets");
    const t = changed((t) => {
      t.secrets = [
        ...(t.secrets ?? []).map((secret) =>
          secret.env === "API_TOKEN"
            ? { ...secret, source: "agent" as const, module: "notes" }
            : secret,
        ),
        {
          key: "board-token",
          label: "Board",
          env: "BOARD_TOKEN",
          source: "agent",
          module: "board",
        },
      ];
    });
    const generation = run(t);
    expect(generation.agentSecrets).toEqual([
      { env: "API_TOKEN", module: "notes" },
      { env: "BOARD_TOKEN", module: "board" },
    ]);
    expect(generation.generatedSecrets).toEqual(["APP_KEY"]);
    // Each is still a secret of the app, with no value and nothing said of where it comes from.
    expect(envOf(generation, "BOARD_TOKEN")).toEqual({ name: "BOARD_TOKEN", secret: true });
    expect(generation.variables).not.toHaveProperty("BOARD_TOKEN");
    expect(generation.sha256).not.toBe(run().sha256);
  });

  it("lists the variables in the template's order: settings, secrets, then SMTP", () => {
    expect(declaredApp(run().declared).app.env.map((entry) => entry.name)).toEqual([
      "SITE_TITLE",
      "SITE_URL",
      "PAGE_SIZE",
      "OPEN_SIGNUP",
      "ADMIN_EMAIL",
      "CDN_HOST",
      "THEME",
      "APP_KEY",
      "API_TOKEN",
      "SMTP_HOST",
      "SMTP_PORT",
      "SMTP_SECURE",
      "MAIL_FROM",
      "SMTP_USER",
      "SMTP_PASSWORD",
    ]);
  });

  it.each([
    ["password", "admin-password", "ADMIN_PASSWORD"],
    ["passwd", "db-passwd", "DB_PASSWD"],
    ["pass", "db-pass", "DB_PASS"],
    ["passphrase", "ssh-passphrase", "SSH_PASSPHRASE"],
    ["passfile", "db-passfile", "DB_PASSFILE"],
    ["pw", "db-pw", "DB_PW"],
    ["secret", "app-secret", "APP_SECRET"],
    ["token", "auth-token", "AUTH_TOKEN"],
    ["key", "signing-key", "SIGNING_KEY"],
    ["api_key", "api-key", "API_KEY"],
    ["credential", "db-credential", "DB_CREDENTIAL"],
    ["cred", "db-cred", "DB_CRED"],
  ])(
    "refuses to emit a %s-named setting in plaintext variables even if template bypassed schema validation",
    (_, key, env) => {
      const t = changed((t) => {
        t.settings?.push({
          key,
          label: "Bad setting",
          env,
          type: "string",
          default: "not-for-variables",
          required: false,
        });
      });
      const result = generate(t, files, sampleInputs, CATALOG);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.problems).toEqual(
        expect.arrayContaining([
          {
            path: expect.stringMatching(/^settings\[\d+\]\.key$/),
            message: expect.stringMatching(/looks like a credential/),
          },
          {
            path: expect.stringMatching(/^settings\[\d+\]\.env$/),
            message: expect.stringMatching(/looks like a credential/),
          },
        ]),
      );
    },
  );

  it("refuses a setting whose env alone looks like a credential", () => {
    const t = changed((t) => {
      t.settings?.push({
        key: "extra-option",
        label: "Extra",
        env: "EXTRA_PW",
        type: "string",
        default: "value",
        required: false,
      });
    });
    const result = generate(t, files, sampleInputs, CATALOG);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems).toEqual([
      {
        path: expect.stringMatching(/^settings\[\d+\]\.env$/),
        message: expect.stringMatching(/looks like a credential/),
      },
    ]);
  });

  it.each([
    ["host", "SMTP_HOST_SECRET"],
    ["port", "SMTP_PW"],
    ["tls", "SMTP_TLS_KEY"],
    ["from", "SMTP_FROM_TOKEN"],
  ])(
    "refuses to emit a credential-named non-secret smtp.env.%s (%s) in plaintext variables",
    (field, env) => {
      const t = changed((t) => {
        if (t.smtp !== undefined) {
          t.smtp.env[field as "host" | "port" | "tls" | "from"] = env;
        }
      });
      const result = generate(t, files, sampleInputs, CATALOG);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.problems).toEqual([
        {
          path: `smtp.env.${field}`,
          message: expect.stringMatching(/looks like a credential/),
        },
      ]);
    },
  );
});

describe("generate: SMTP", () => {
  const relay = { host: "smtp.example.com", port: 587, tls: "starttls", from: "site@example.com" };

  it("maps the SMTP settings to the template's variables, the login as a user's secrets", () => {
    const generation = run();
    for (const name of ["SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "MAIL_FROM"]) {
      expect(envOf(generation, name)).toEqual({ name, secret: false });
    }
    for (const name of ["SMTP_USER", "SMTP_PASSWORD"]) {
      expect(envOf(generation, name)).toEqual({
        name,
        secret: true,
        optional: true,
      });
    }
    expect(generation.variables).toEqual(
      expect.objectContaining({
        SMTP_HOST: "smtp.example.com",
        SMTP_PORT: "587",
        SMTP_SECURE: "tls",
        MAIL_FROM: "site@example.com",
      }),
    );
    expect(generation.variables).not.toHaveProperty("SMTP_USER");
    expect(generation.variables).not.toHaveProperty("SMTP_PASSWORD");
  });

  it.each([
    ["starttls", 587, "tls"],
    ["implicit", 465, "ssl"],
    ["none", 25, ""],
  ])("maps the TLS mode %s through the template's tlsValues", (tls, port, value) => {
    const generation = run(template, { ...sampleInputs, smtp: { ...relay, tls, port } });
    expect(generation.variables.SMTP_SECURE).toBe(value);
  });

  it("keeps the login's user name out of the output and its hash: it may be an API token", () => {
    const username = ["relay", "user", "name"].join("-");
    const generation = run(template, { ...sampleInputs, smtp: { ...relay, login: { username } } });
    expect(JSON.stringify(generation)).not.toContain(username);
    expect(generation.sha256).toBe(run(template, { ...sampleInputs, smtp: relay }).sha256);
  });

  it("lists the login's variables, optional, whether or not a login is given", () => {
    const generation = run(template, { ...sampleInputs, smtp: relay });
    expect(envOf(generation, "SMTP_USER")).toEqual({
      name: "SMTP_USER",
      secret: true,
      optional: true,
    });
    expect(envOf(generation, "SMTP_PASSWORD")?.optional).toBe(true);
  });

  it("lists no login variables for an app that takes no login", () => {
    const t = changed((t) => {
      delete t.smtp?.env.username;
      delete t.smtp?.env.password;
    });
    const generation = run(t, { ...sampleInputs, smtp: relay });
    expect(declaredApp(generation.declared).app.env.map((entry) => entry.name)).toEqual(
      expect.not.arrayContaining(["SMTP_USER", "SMTP_PASSWORD"]),
    );
  });

  it("leaves SMTP out when the app's need is optional and no SMTP is given", () => {
    const { smtp: _, ...inputs } = sampleInputs;
    const generation = run(template, inputs);
    expect(declaredApp(generation.declared).app.env.map((entry) => entry.name)).not.toContain(
      "SMTP_HOST",
    );
    expect(generation.variables).not.toHaveProperty("SMTP_HOST");
  });

  it("records the SMTP settings without the login", () => {
    expect(run().inputsRecorded.smtp).toEqual({
      host: "smtp.example.com",
      port: 587,
      tls: "starttls",
      from: "site@example.com",
    });
  });

  it("fails with a plain message when the app needs SMTP and none is given", () => {
    const t = changed((t) => {
      if (t.smtp !== undefined) t.smtp.need = "required";
    });
    const { smtp: _, ...inputs } = sampleInputs;
    expect(generate(t, files, inputs, CATALOG)).toEqual({
      ok: false,
      problems: [
        {
          path: "smtp",
          message: expect.stringMatching(
            /^is required: Sample app can't run without an SMTP server/,
          ),
        },
      ],
    });
  });
});

describe("generate: services, workers and storage", () => {
  it("maps each service to its kind and memory: the core picks its version", () => {
    expect(declaredApp(run().declared).services).toEqual([{ kind: "mariadb", memoryMb: 512 }]);
  });

  it("writes a service's options, which every core schema copied here takes", () => {
    const t = changed((t) => {
      t.services = [
        {
          kind: "postgres",
          memoryMb: 512,
          licence: "PostgreSQL",
          options: { extensions: ["vector", "pg_trgm"] },
        },
        { kind: "valkey", memoryMb: 256, licence: "BSD-3-Clause", options: { mode: "cache" } },
      ];
    });
    const generation = run(TemplateSchema.parse(t));
    const file = parse(generation.files["opscrew/declared.yaml"] ?? "");
    expect(file.services).toEqual([
      { kind: "postgres", memoryMb: 512, options: { extensions: ["vector", "pg_trgm"] } },
      { kind: "valkey", memoryMb: 256, options: { mode: "cache" } },
    ]);
    for (const core of [CORE_TAG, NEXT_CORE, LINUXGSM_CORE, LATEST_CORE] as const) {
      expect(coreCheck(file, core)).toEqual({ ok: true });
    }
  });

  it("maps each worker", () => {
    expect(declaredApp(run().declared).processes.workers).toEqual([
      { name: "queue", command: "php worker.php", memoryMb: 256 },
    ]);
  });

  it("gives a worker the time to stop its template sets, which every core takes", () => {
    const t = changed((t) => {
      t.workers = [{ name: "queue", command: "php worker.php", stopGraceSeconds: 120 }];
    });
    const { declared } = run(t);
    expect(declaredApp(declared).processes.workers[0]).toMatchObject({ stopGraceSeconds: 120 });
    for (const core of [CORE_TAG, NEXT_CORE, LINUXGSM_CORE, LATEST_CORE] as const) {
      expect(coreCheck(declared, core)).toEqual({ ok: true });
    }
  });

  it("gives empty lists for a template without services or workers", () => {
    const t = changed((t) => {
      delete t.services;
      delete t.workers;
    });
    expect(declaredApp(run(t).declared).services).toEqual([]);
    expect(declaredApp(run(t).declared).processes.workers).toEqual([]);
  });

  it("maps the storage folder relative to the working folder", () => {
    expect(declaredApp(run().declared).storage).toEqual({ files: { dir: "data" } });
    const t = changed((t) => {
      delete t.storage;
    });
    expect(run(t).declared).not.toHaveProperty("storage");
  });
});

describe("generate: blockers", () => {
  const codes = (generation: Generation) => generation.blockers.map((blocker) => blocker.code);

  it("reports no blockers when the template needs no extra ports, extra folders, or sidecars", () => {
    const t = changed((t) => {
      delete t.ports;
    });
    expect(run(t).blockers).toEqual([]);
  });

  it("has G3 for public ports, naming them", () => {
    const generation = run();
    expect(codes(generation)).toEqual(["G3"]);
    expect(generation.blockers[0]?.message).toMatch(/no other public port.*2525\/tcp/);
  });

  it("has G4 for more than one storage folder, mapping the first", () => {
    const t = changed((t) => {
      t.storage?.push({ path: "/srv/app/cache", purpose: "Cache." });
    });
    const generation = run(t);
    expect(codes(generation)).toEqual(["G3", "G4"]);
    expect(generation.blockers[1]?.message).toMatch(
      /one persistent folder.*`\/srv\/app\/data`, `\/srv\/app\/cache`/,
    );
    expect(generation.blockers[1]).toEqual({
      code: "G4",
      message: expect.any(String),
      folders: ["/srv/app/data", "/srv/app/cache"],
    });
    expect(declaredApp(generation.declared).storage).toEqual({ files: { dir: "data" } });
  });

  describe("G6", () => {
    const withSidecar = (withBuilder = true) =>
      changed((t) => {
        t.images.sidecar = { ...t.images.app, repository: "example.org/sample/sidecar" } as never;
        if (!withBuilder) delete t.images.builder;
      });
    const dockerfile = (...lines: string[]) => ({ Dockerfile: `${lines.join("\n")}\n` });

    it("has G6 for an image other than `app` that no starter file references", () => {
      const generation = run(withSidecar());
      expect(codes(generation)).toEqual(["G3", "G6"]);
      expect(generation.blockers[1]?.message).toMatch(/other image.*`sidecar`/);
      expect(generation.blockers[1]?.message).not.toMatch(/builder/);
      expect(generation.blockers[1]).toEqual({
        code: "G6",
        message: expect.any(String),
        images: ["sidecar"],
      });
    });

    it("has G6 for an image only a compose file references", () => {
      const starter = {
        ...files,
        "compose.yaml": "services:\n  side:\n    image: {{image:sidecar}}\n",
      };
      expect(codes(run(withSidecar(), sampleInputs, starter))).toEqual(["G3", "G6"]);
    });

    it.each([
      ["a README", { "README.md": "Runs {{image:sidecar}} beside the app.\n" }],
      ["another Dockerfile", { "Dockerfile.worker": "FROM {{image:sidecar}}\n" }],
      ["a comment in the Dockerfile", dockerfile("# FROM {{image:sidecar}}", "FROM {{image:app}}")],
      ["a RUN line", dockerfile("FROM {{image:app}}", "RUN echo {{image:sidecar}}")],
    ])("has G6 for an image only %s references", (_, extra) => {
      const starter = { Dockerfile: "FROM {{image:app}}\n", ...extra };
      expect(codes(run(withSidecar(), sampleInputs, starter))).toContain("G6");
    });

    it.each([
      ["a FROM line", dockerfile("FROM {{image:sidecar}} AS side", "FROM {{image:app}}")],
      [
        "a continued FROM line",
        dockerfile("FROM \\", "  {{image:sidecar}} AS side", "FROM {{image:app}}"),
      ],
      ["a COPY --from=", dockerfile("FROM {{image:app}}", "COPY --from={{image:sidecar}} /a /b")],
      [
        "a mount's from=",
        dockerfile(
          "FROM {{image:app}}",
          "RUN --mount=type=bind,from={{image:sidecar}},target=/s ls",
        ),
      ],
    ])("has no G6 for an image the root Dockerfile uses on %s", (_, starter) => {
      expect(codes(run(withSidecar(false), sampleInputs, starter))).not.toContain("G6");
    });

    it("has G6 for every image but `app` when the template has no Dockerfile", () => {
      const generation = run(withSidecar(), sampleInputs, { "config.php": "<?php\n" });
      expect(generation.blockers.find((b) => b.code === "G6")).toMatchObject({
        images: ["builder", "sidecar"],
      });
    });
  });

  it("refuses a starter file naming an image the template lacks", () => {
    const starter = { Dockerfile: "FROM {{image:app}}\nCOPY --from={{image:nope}} /a /b\n" };
    expect(generate(template, starter, sampleInputs, CATALOG)).toEqual({
      ok: false,
      problems: [
        {
          path: "files/Dockerfile",
          message: "line 2: names the image `nope`, which the template's `images` lacks",
        },
      ],
    });
  });

  it("writes the template's health check, and `process` before core 0.2.15 when it has a start period", () => {
    const at = (coreVersion: string, healthCheck: Template["healthCheck"]) => {
      const t = changed((t) => {
        delete t.web;
        t.targets = ["server"];
        t.healthCheck = healthCheck;
      });
      const generation = ok(
        generate(TemplateSchema.parse(t), files, sampleInputs, { ...CATALOG, coreVersion }),
      );
      const file = parse(generation.files["opscrew/declared.yaml"] ?? "");
      expect(coreCheck(file, coreVersion === "0.2.14" ? CORE_TAG : "0.2.17")).toEqual({ ok: true });
      return file.app.healthCheck;
    };
    const check = { command: "check --port 25565", startPeriodSeconds: 600 };
    const keys = ["kind", "command", "startPeriodSeconds"];
    for (const given of [check, { kind: "command" as const, ...check }]) {
      expect(Object.keys(at("0.2.17", given))).toEqual(keys);
    }
    expect(at("0.2.14", check)).toEqual({ kind: "process" });
    expect(at("0.2.14", { command: "check" })).toEqual({ kind: "command", command: "check" });
    for (const core of ["0.2.15", "0.2.17"]) {
      expect(at(core, check)).toEqual({ kind: "command", ...check });
      expect(at(core, { command: "check" })).toEqual({ kind: "command", command: "check" });
      expect(at(core, undefined)).toEqual({ kind: "process" });
    }
  });

  it("writes LinuxGSM's check from core 0.2.18, and `process` before it as without one", () => {
    const at = (coreVersion: string, healthCheck: Template["healthCheck"]) => {
      const t = changed((t) => {
        delete t.web;
        t.targets = ["server"];
        t.game = { console: "linuxgsm" };
        t.healthCheck = healthCheck;
      });
      return ok(
        generate(TemplateSchema.parse(t), files, sampleInputs, { ...CATALOG, coreVersion }),
      );
    };
    const check = { kind: "linuxgsm" as const, installSeconds: 7200 };
    for (const core of ["0.2.14", "0.2.15", "0.2.17"]) {
      const generation = at(core, check);
      const without = at(core, undefined);
      expect(generation.files["opscrew/declared.yaml"]).toBe(
        without.files["opscrew/declared.yaml"],
      );
      expect(declaredApp(generation.declared).app.healthCheck).toEqual({ kind: "process" });
      expect(generation.blockers).toEqual(without.blockers);
    }
    const { declared } = at("0.2.18", check);
    expect(declaredApp(declared).app.healthCheck).toEqual(check);
    expect(coreCheck(declared, "0.2.18")).toEqual({ ok: true });
    expect(coreCheck(declared, "0.2.17").ok).toBe(false);
  });

  it("emits a process health check without `web`, and omits healthCheck when `web` is present", () => {
    const t = changed((t) => {
      delete t.web;
    });
    const generation = run(t);
    expect(codes(generation)).toEqual(["G3"]);
    expect(declaredApp(generation.declared).app.healthCheck).toEqual({ kind: "process" });
    expect(declaredApp(generation.declared).app).not.toHaveProperty("port");
    expect(declaredApp(generation.declared).app).not.toHaveProperty("healthPath");
    expect(declaredApp(run().declared).app).not.toHaveProperty("healthCheck");
  });
});

describe("generate: what it records", () => {
  it("carries ports, mail, resources and provides unchanged for a later preflight", () => {
    expect(run().requirements).toEqual({
      ports: template.ports,
      mail: template.mail,
      resources: template.resources,
      provides: template.provides,
    });
    const t = changed((t) => {
      delete t.ports;
      delete t.mail;
      delete t.provides;
    });
    expect(run(t).requirements).toEqual({ resources: template.resources });
  });

  it("returns the image pins", () => {
    expect(run().pins).toEqual(template.images);
  });

  it("records the inputs it was given, less the SMTP login", () => {
    const { login: _, ...smtp } = sampleInputs.smtp ?? { login: undefined };
    expect(run().inputsRecorded).toEqual({ ...sampleInputs, smtp });
  });

  it("names the catalog's commit and the template it comes from", () => {
    expect(run().source).toEqual({
      commit: CATALOG.commit,
      template: "sample-app",
      version: "1.2.3",
    });
  });

  it("fails on inputs that don't fit the template, every problem with its field", () => {
    const result = generate(
      template,
      files,
      { settings: { colour: "blue", theme: "blue" } },
      CATALOG,
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.problems.map((problem) => problem.path)).toEqual([
      "settings.colour",
      "settings.theme",
      "settings.site-url",
      "settings.admin-email",
    ]);
  });
});

describe("generate: deterministic", () => {
  it("gives the same bytes for the same inputs twice", () => {
    expect(JSON.stringify(run())).toBe(JSON.stringify(run()));
  });

  it("gives the same bytes whatever order the inputs' keys come in", () => {
    const reordered = {
      smtp: sampleInputs.smtp,
      settings: Object.fromEntries(Object.entries(sampleInputs.settings).reverse()),
      domain: sampleInputs.domain,
    };
    expect(JSON.stringify(run(template, reordered))).toBe(JSON.stringify(run()));
  });

  it("returns the SHA-256 of the rest of its output, as JSON with sorted keys", () => {
    const { sha256, ...rest } = run();
    expect(sha256).toBe(createHash("sha256").update(JSON.stringify(rest)).digest("hex"));
    expect(JSON.stringify(rest)).toBe(JSON.stringify(sorted(rest)));
  });

  it("changes the SHA-256 when an input changes", () => {
    const other = run(template, {
      ...sampleInputs,
      settings: { ...sampleInputs.settings, theme: "light" },
    });
    expect(other.sha256).not.toBe(run().sha256);
  });

  it("keeps a variable named __proto__ as an ordinary entry", () => {
    const t = changed((t) => {
      t.settings?.push({
        key: "proto",
        label: "Proto",
        env: "__proto__",
        type: "string",
        default: "x",
        required: false,
      });
    });
    const generation = run(t);
    expect(Object.hasOwn(generation.variables, "__proto__")).toBe(true);
    expect(JSON.stringify(generation.variables)).toContain('"__proto__":"x"');
  });
});

describe("sha256Hex", () => {
  it.each([
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    [
      "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    ],
  ])("hashes the NIST vector %j", (text, digest) => {
    expect(sha256Hex(text)).toBe(digest);
  });

  it("agrees with Node's SHA-256 on every length across block borders, and on UTF-8", () => {
    for (let length = 0; length < 200; length++) {
      const text = "é€x".repeat(length).slice(0, length);
      expect(sha256Hex(text), String(length)).toBe(createHash("sha256").update(text).digest("hex"));
    }
  });
});

describe("generate: public ports, volumes and companions from core 0.2.15", () => {
  const ROOT = fileURLToPath(new URL("../..", import.meta.url));
  const entries = new Map<string, CatalogEntry>();

  beforeAll(async () => {
    const ids = ["example-bot", "game-mcb", "icecast", "immich", "paperless-ngx"];
    const tree = await readTree(ROOT, ["catalog.yaml", ...ids.map((id) => `templates/${id}`)]);
    const result = validateCatalog(tree);
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    for (const entry of result.templates) entries.set(entry.template.id, entry);
    entries.set("mail-stack", mailStackEntry());
  });

  /** Synthetic 18-container Docker mail stack entry proving companion ports, volumes, and blockers. */
  function mailStackEntry(): CatalogEntry {
    const pin = (repository: string, tag: string) => ({
      repository,
      tag,
      digest: `sha256:${"0123456789abcdef".repeat(4)}`,
    });
    const otherNames = [
      "unbound",
      "mariadb",
      "redis",
      "clamd",
      "rspamd",
      "php-fpm",
      "sogo",
      "dovecot",
      "postfix",
      "postfix-tlspol",
      "memcached",
      "acme",
      "netfilter",
      "watchdog",
      "dockerapi",
      "olefy",
      "ofelia",
    ];
    const template = TemplateSchema.parse({
      id: "mail-stack",
      name: "Mail Stack",
      summary: "Synthetic multi-container mail stack.",
      category: "mail",
      stage: "available",
      upstream: {
        homepage: "https://mailcow.email",
        source: "https://github.com/mailcow/mailcow-dockerized",
        licence: "GPL-3.0-only",
      },
      version: "2026-11b",
      images: {
        app: pin("ghcr.io/mailcow/nginx", "1.30.7-1"),
        ...Object.fromEntries(otherNames.map((n) => [n, pin(`ghcr.io/mailcow/${n}`, "1.0")])),
      },
      workdir: "/",
      web: { port: 80, healthPath: "/", maxBodyMb: 128 },
      ports: [
        { port: 25, protocol: "tcp", purpose: "SMTP, mail from other servers." },
        { port: 465, protocol: "tcp", purpose: "SMTP submission over implicit TLS." },
        { port: 587, protocol: "tcp", purpose: "SMTP submission with STARTTLS." },
        { port: 143, protocol: "tcp", purpose: "IMAP." },
        { port: 993, protocol: "tcp", purpose: "IMAP over implicit TLS." },
        { port: 110, protocol: "tcp", purpose: "POP3." },
        { port: 995, protocol: "tcp", purpose: "POP3 over implicit TLS." },
        { port: 4190, protocol: "tcp", purpose: "ManageSieve, mail filter rules." },
      ],
      storage: [
        { path: "/var/vmail", purpose: "Mailboxes (dovecot's vmail volume)." },
        { path: "/mail_crypt", purpose: "Mail encryption keys (dovecot's crypt volume)." },
        { path: "/var/lib/mysql", purpose: "Accounts, domains and settings (MariaDB's data)." },
        { path: "/data", purpose: "Redis's data." },
        { path: "/var/lib/rspamd", purpose: "Spam filter data (rspamd's volume)." },
        { path: "/var/spool/postfix", purpose: "The mail queue (postfix's spool)." },
      ],
      resources: { memoryMb: { minimum: 6144, recommended: 8192 }, diskGb: 20 },
      settings: [
        {
          key: "hostname",
          label: "Mail server's hostname",
          env: "MAILCOW_HOSTNAME",
          type: "hostname",
          fill: "domain",
          required: true,
        },
      ],
      targets: ["server"],
      actions: ["deploy", "logs", "restore", "destroy"],
    });
    return {
      template,
      files: { Dockerfile: "FROM {{image:app}}\nWORKDIR /\n" },
      sampleInputs: { domain: "mail.example.com", settings: {} },
    };
  }

  function entryOf(id: string): CatalogEntry {
    const entry = entries.get(id);
    if (entry === undefined) throw new Error(`the catalog has ${id}`);
    return entry;
  }

  /** The catalog's template `id`, as `change` alters it, generated for `coreVersion`. */
  function at(
    id: string,
    coreVersion: string | undefined,
    change: (t: Template) => void = () => {},
    inputs?: (sample: GenerationInputs) => GenerationInputs,
  ): Generation {
    const entry = entryOf(id);
    const t = structuredClone(entry.template);
    change(t);
    const parsed = TemplateSchema.safeParse(t);
    if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
    const given = inputs ? inputs(structuredClone(entry.sampleInputs)) : entry.sampleInputs;
    return ok(generate(t, entry.files, given, { ...CATALOG, coreVersion }));
  }

  /** The generated `opscrew/declared.yaml`, as the core's 0.2.15 schema reads it. */
  function fits(generation: Generation) {
    const file = parse(generation.files["opscrew/declared.yaml"] ?? "");
    expect(file).toEqual(generation.declared);
    expect(coreCheck(file, NEXT_CORE)).toEqual({ ok: true });
  }

  const codes = (generation: Generation) => generation.blockers.map((blocker) => blocker.code);

  /** The declared app's named volumes, or none. */
  const volumesOf = ({ declared }: Generation) => {
    const { storage } = declaredApp(declared);
    return storage !== undefined && "volumes" in storage ? storage.volumes : [];
  };

  /** mailcow's other images, by which container listens on each port and keeps each folder. */
  const MAILCOW_PORTS: Record<number, string> = {
    25: "postfix",
    465: "postfix",
    587: "postfix",
    143: "dovecot",
    993: "dovecot",
    110: "dovecot",
    995: "dovecot",
    4190: "dovecot",
  };
  const MAILCOW_FOLDERS: Record<string, string> = {
    "/var/vmail": "dovecot",
    "/mail_crypt": "dovecot",
    "/var/lib/mysql": "mariadb",
    "/data": "redis",
    "/var/lib/rspamd": "rspamd",
    "/var/spool/postfix": "postfix",
  };

  /** mailcow with each port's and folder's container named, and `companions` as the test runs. */
  const mailcow =
    (companions: string[] | "all") =>
    (t: Template): void => {
      for (const port of t.ports ?? []) port.image = MAILCOW_PORTS[port.port];
      for (const folder of t.storage ?? []) folder.image = MAILCOW_FOLDERS[folder.path];
      const images =
        companions === "all" ? Object.keys(t.images).filter((n) => n !== "app") : companions;
      t.companions = images.map((image) => ({
        image,
        memoryMb: 256,
        ...(image === "postfix" && { envFrom: ["MAILCOW_HOSTNAME"] }),
      }));
    };

  describe("a game's TCP and UDP ports", () => {
    it("go into app.publicPorts, and G3 isn't reported on a server", () => {
      const generation = at("game-mcb", "0.2.15", (t) => {
        t.targets = ["server"];
      });
      const purposes = entryOf("game-mcb").template.ports?.map((p) => p.purpose);
      expect(declaredApp(generation.declared).app.publicPorts).toEqual([
        { port: 19132, protocol: "tcp", purpose: purposes?.[0] },
        { port: 19132, protocol: "udp", purpose: purposes?.[1] },
      ]);
      expect(generation.blockers).toEqual([]);
      fits(generation);
    });

    it("stay a G3 blocker on Portainer only, where the core opens no public port", () => {
      // The game templates target a server only; the ports are a game's all the same.
      const generation = at("game-mcb", "0.2.15", (t) => {
        t.targets = ["server", "portainer"];
        delete t.healthCheck;
      });
      expect(declaredApp(generation.declared).app.publicPorts).toHaveLength(2);
      expect(generation.blockers).toEqual([
        {
          code: "G3",
          message: expect.stringMatching(/Portainer.*19132\/udp/),
          targets: ["portainer"],
        },
      ]);
      expect(PUBLIC_PORTS_REFUSED_ON).toEqual(["portainer"]);
      fits(generation);
    });

    it("keep G3 without targets below 0.2.15, on every target", () => {
      const [g3] = at("game-mcb", undefined).blockers;
      expect(g3).toEqual({ code: "G3", message: expect.any(String) });
    });

    it("keep G3 for every target when a port belongs to no running container", () => {
      const generation = at("mail-stack", "0.2.15", (t) => {
        mailcow(["postfix"])(t);
        t.targets = ["server", "portainer"];
      });
      const g3 = generation.blockers.filter((b) => b.code === "G3");
      expect(g3).toEqual([{ code: "G3", message: expect.stringContaining("143/tcp") }]);
    });

    it("count a companion's ports on Portainer too", () => {
      const generation = at("mail-stack", "0.2.15", (t) => {
        mailcow("all")(t);
        t.targets = ["server", "portainer"];
      });
      expect(generation.blockers).toEqual([
        { code: "G3", message: expect.stringContaining("25/tcp"), targets: ["portainer"] },
      ]);
    });

    it("stay a G3 blocker below 0.2.15", () => {
      const generation = at("game-mcb", "0.2.14");
      expect(codes(generation)).toEqual(["G3", "G8"]);
      expect(declaredApp(generation.declared).app).not.toHaveProperty("publicPorts");
    });
  });

  describe("a switch that opens a port (`settings[].opens`)", () => {
    const opens = {
      port: 8000,
      protocol: "tcp" as const,
      purpose: "Broadcasting programs.",
      about: "Programs can connect.",
      risk: "The password isn't encrypted on its way.",
      connect: [{ label: "User", value: "source" }],
    };
    const NEXT = { ...CATALOG, coreVersion: NEXT_CORE };
    const flag = { key: "programs", label: "Let programs connect", type: "boolean" as const };
    const web = { port: 8000, healthPath: "/health" };
    const companions = [{ image: "dj", memoryMb: 128 }];
    const make = (change: (t: Template) => void) =>
      TemplateSchema.parse(
        changed((t) => {
          t.targets = ["server", "portainer"];
          t.web = web;
          t.workdir = "/";
          delete t.ports;
          t.images.dj = t.images.app as Template["images"][string];
          t.companions = companions;
          change(t);
        }),
      );
    const without = () => make(() => {});
    const withSwitch = (env?: string, image?: string) =>
      make((t) => {
        t.settings = [
          ...(t.settings ?? []),
          {
            ...flag,
            ...(env && { env }),
            default: false,
            required: false,
            opens: { ...opens, ...(image && { image }) },
          },
        ];
      });
    const given = (value?: boolean) => ({
      ...sampleInputs,
      settings: { ...sampleInputs.settings, ...(value !== undefined && { programs: value }) },
    });
    const made = (t: Template, value?: boolean, catalog: object = NEXT) =>
      ok(generate(t, files, given(value), { ...CATALOG, ...catalog }));

    it("generates off, byte for byte, what the template does without it", () => {
      expect(made(withSwitch(), false)).toEqual(made(without()));
      expect(made(withSwitch())).toEqual(made(without()));
      // One whose variable the app reads says `false`, as any other setting.
      const { app } = declaredApp(made(withSwitch("LIVE"), false).declared);
      expect(app).not.toHaveProperty("publicPorts");
      expect(made(withSwitch("LIVE"), false).variables).toMatchObject({ LIVE: "false" });
    });

    it("opens the port on, on the app or its companion, as the core's schema takes it", () => {
      const port = { port: 8000, protocol: "tcp", purpose: "Broadcasting programs." };
      for (const core of [NEXT_CORE, LATEST_CORE] as const) {
        const app = made(withSwitch(), true, { coreVersion: core });
        expect(declaredApp(app.declared).app.publicPorts).toEqual([port]);
        expect(declaredApp(app.declared).app.env).toEqual(
          declaredApp(made(without(), undefined, { coreVersion: core }).declared).app.env,
        );
        expect(coreCheck(app.declared, core)).toEqual({ ok: true });
        const dj = made(withSwitch("LIVE", "dj"), true, { coreVersion: core });
        expect(declaredApp(dj.declared).app).not.toHaveProperty("publicPorts");
        expect(declaredApp(dj.declared).companions).toMatchObject([
          { name: "dj", publicPorts: [port] },
        ]);
        expect(dj.variables).toMatchObject({ LIVE: "true" });
        expect(coreCheck(dj.declared, core)).toEqual({ ok: true });
      }
      expect(made(withSwitch(), true).requirements.ports).toEqual([port]);
    });

    it("records the choice, which generates the same again", () => {
      const on = made(withSwitch(), true);
      expect(on.inputsRecorded.settings).toMatchObject({ programs: true });
      expect(ok(generate(withSwitch(), files, on.inputsRecorded, NEXT))).toEqual(on);
    });

    it("can't go to a Portainer while it is on, and says what to turn off", () => {
      expect(made(withSwitch(), false).blockers).toEqual([]);
      expect(made(withSwitch(), true).blockers).toEqual([
        {
          code: "G3",
          message:
            "The core opens no public port on Portainer without a Docker Swarm, whose stack publishes only the web address. “Let programs connect” needs 8000/tcp: turn it off to use Portainer.",
          targets: ["portainer"],
        },
      ]);
    });

    it("keeps the blocker of every target for a core that opens no port", () => {
      const [blocker] = made(withSwitch(), true, { coreVersion: "0.2.14" }).blockers.filter(
        ({ code }) => code === "G3",
      );
      expect(blocker?.message).toContain("8000/tcp (Broadcasting programs)");
      expect(blocker).not.toHaveProperty("targets");
    });
  });

  describe("several kept folders", () => {
    it("become named volumes relative to the working folder, and G4 isn't reported", () => {
      const generation = at("immich", "0.2.15");
      const purposes = entryOf("immich").template.storage?.map((s) => s.purpose);
      expect(declaredApp(generation.declared).storage).toEqual({
        volumes: [
          { name: "data", dir: "data", purpose: purposes?.[0] },
          { name: "cache", dir: "cache", purpose: purposes?.[1] },
          { name: "model-cache", dir: "model-cache", purpose: purposes?.[2] },
          { name: "postgresql-data", dir: "var/lib/postgresql/data", purpose: purposes?.[3] },
        ],
      });
      expect(codes(generation)).toEqual([]);
      fits(generation);
    });

    it("keep one folder as the kept folder, as below 0.2.15", () => {
      expect(declaredApp(run(template).declared).storage).toEqual({ files: { dir: "data" } });
      expect(
        ok(generate(template, files, sampleInputs, { ...CATALOG, coreVersion: "0.2.15" })),
      ).toMatchObject({ declared: { storage: { files: { dir: "data" } } } });
    });

    it("leave out a folder of an image that runs as neither the app nor a companion, as G4", () => {
      const t = changed((t) => {
        for (const folder of t.storage ?? []) folder.image = "builder";
      });
      const generation = ok(
        generate(t, files, sampleInputs, { ...CATALOG, coreVersion: "0.2.15" }),
      );
      expect(generation.declared).not.toHaveProperty("storage");
      expect(generation.blockers.find((b) => b.code === "G4")).toMatchObject({
        folders: ["/srv/app/data"],
      });
      // Below 0.2.15 the folder's image isn't read: the first folder is kept as before.
      expect(declaredApp(run(t).declared).storage).toEqual({ files: { dir: "data" } });
    });

    it("stay a G4 blocker below 0.2.15, keeping the first", () => {
      const generation = at("immich", "0.2.14");
      expect(codes(generation)).toEqual(["G4", "G6"]);
      expect(declaredApp(generation.declared).storage).toEqual({ files: { dir: "data" } });
    });
  });

  describe("a mail stack's companions", () => {
    it("run each other image with its memory, variables, ports and folders, and no blocker is left", () => {
      const generation = at("mail-stack", "0.2.15", mailcow("all"));
      expect(generation.blockers).toEqual([]);
      expect(declaredApp(generation.declared).app).not.toHaveProperty("publicPorts");
      expect(declaredApp(generation.declared).companions).toHaveLength(17);
      const companion = (name: string) =>
        declaredApp(generation.declared).companions?.find((c) => c.name === name);
      const pin = entryOf("mail-stack").template.images.postfix;
      expect(companion("postfix")).toEqual({
        name: "postfix",
        image: pin,
        memoryMb: 256,
        envFrom: ["MAILCOW_HOSTNAME"],
        volumes: [{ volume: "postfix", target: "/var/spool/postfix" }],
        publicPorts: [
          { port: 25, protocol: "tcp", purpose: "SMTP, mail from other servers." },
          { port: 465, protocol: "tcp", purpose: "SMTP submission over implicit TLS." },
          { port: 587, protocol: "tcp", purpose: "SMTP submission with STARTTLS." },
        ],
      });
      expect(companion("dovecot")?.volumes).toEqual([
        { volume: "vmail", target: "/var/vmail" },
        { volume: "mail-crypt", target: "/mail_crypt" },
      ]);
      expect(companion("dovecot")?.publicPorts?.map((p) => p.port)).toEqual([
        143, 993, 110, 995, 4190,
      ]);
      expect(companion("memcached")).toEqual({
        name: "memcached",
        image: entryOf("mail-stack").template.images.memcached,
        memoryMb: 256,
      });
      // The core's rules between the parts, which its JSON schema can't carry.
      const volumes = new Set(volumesOf(generation).map((v) => v.name));
      const mounts =
        declaredApp(generation.declared).companions?.flatMap((c) => c.volumes ?? []) ?? [];
      expect(mounts.every((mount) => volumes.has(mount.volume))).toBe(true);
      const env = new Set(declaredApp(generation.declared).app.env.map((v) => v.name));
      const envFrom =
        declaredApp(generation.declared).companions?.flatMap((c) => c.envFrom ?? []) ?? [];
      expect(envFrom.every((name) => env.has(name))).toBe(true);
      fits(generation);
    });

    it("leave the blockers of the containers that have none: their ports, folders and images", () => {
      const generation = at("mail-stack", "0.2.15", mailcow(["postfix"]));
      expect(codes(generation)).toEqual(["G3", "G4", "G6"]);
      const [g3, g4, g6] = generation.blockers;
      expect(g3?.message).toContain("143/tcp");
      expect(g3?.message).not.toContain("25/tcp");
      expect(g4).toMatchObject({
        folders: ["/var/vmail", "/mail_crypt", "/var/lib/mysql", "/data", "/var/lib/rspamd"],
      });
      expect(g6).toMatchObject({ images: expect.not.arrayContaining(["postfix"]) });
      expect(g6?.code === "G6" && g6.images).toHaveLength(16);
      expect(declaredApp(generation.declared).storage).toEqual({
        volumes: [{ name: "postfix", dir: "var/spool/postfix", purpose: expect.any(String) }],
      });
      expect(declaredApp(generation.declared).companions?.map((c) => c.name)).toEqual(["postfix"]);
      fits(generation);
    });

    it("put a port or folder without a container on the app", () => {
      const generation = at("mail-stack", "0.2.15");
      expect(declaredApp(generation.declared).app.publicPorts).toHaveLength(8);
      expect(volumesOf(generation)).toHaveLength(6);
      expect(generation.declared).not.toHaveProperty("companions");
      expect(codes(generation)).toEqual(["G6"]);
      fits(generation);
    });
  });

  describe("a companion's variables", () => {
    const broker = (t: Template) => {
      t.companions = [{ image: "broker", memoryMb: 64, envFrom: ["PAPERLESS_EMAIL_HOST"] }];
      t.storage = t.storage?.filter((folder) => folder.image === undefined);
    };
    const withoutSmtp = ({ smtp: _, ...rest }: GenerationInputs) => rest;

    it("leave out an SMTP variable the app doesn't get, so the core finds each in app.env", () => {
      const generation = at("paperless-ngx", "0.2.15", broker, withoutSmtp);
      const env = declaredApp(generation.declared).app.env.map((v) => v.name);
      expect(env).not.toContain("PAPERLESS_EMAIL_HOST");
      expect(declaredApp(generation.declared).companions).toEqual([
        { name: "broker", image: entryOf("paperless-ngx").template.images.broker, memoryMb: 64 },
      ]);
      expect(codes(generation)).toEqual(["G11"]);
      fits(generation);
    });

    it("keep it when the app gets it", () => {
      const generation = at("paperless-ngx", "0.2.15", broker);
      expect(declaredApp(generation.declared).companions?.[0]?.envFrom).toEqual([
        "PAPERLESS_EMAIL_HOST",
      ]);
      fits(generation);
    });
  });

  describe("a companion's user", () => {
    const withUser = (t: Template) => {
      t.companions = [{ image: "broker", memoryMb: 64, user: "999:1000", command: ["--x"] }];
      t.storage = t.storage?.filter((folder) => folder.image === undefined);
    };

    it("is written into the declared companion, after the memory, as the core's 0.2.15 takes it", () => {
      const generation = at("paperless-ngx", "0.2.15", withUser);
      const written = parse(generation.files["opscrew/declared.yaml"] ?? "").companions;
      expect(written).toEqual([expect.objectContaining({ name: "broker", user: "999:1000" })]);
      expect(Object.keys(written[0])).toEqual(["name", "image", "memoryMb", "user", "command"]);
      fits(generation);
    });

    it("isn't written below 0.2.15, where no companion is", () => {
      const before = at("paperless-ngx", undefined, withUser);
      expect(before.files["opscrew/declared.yaml"]).not.toContain("999:1000");
      expect(at("paperless-ngx", "0.2.14", withUser)).toEqual(before);
    });

    it("is left out of a companion without one", () => {
      const generation = at("paperless-ngx", "0.2.15", (t) => {
        withUser(t);
        for (const companion of t.companions ?? []) delete companion.user;
      });
      expect(declaredApp(generation.declared).companions?.[0]).not.toHaveProperty("user");
      fits(generation);
    });
  });

  describe("a companion's command", () => {
    const COMMAND = ["--appendonly", "yes", "--dir", "/data"];
    const withCommand =
      (command: string[] = COMMAND) =>
      (t: Template) => {
        t.companions = [
          { image: "broker", memoryMb: 64, envFrom: ["PAPERLESS_EMAIL_HOST"], command },
        ];
        t.storage = t.storage?.filter((folder) => folder.image === undefined);
      };
    /** The declared companions as `opscrew/declared.yaml` holds them, keys in the file's order. */
    const companionsInFile = (generation: Generation) =>
      parse(generation.files["opscrew/declared.yaml"] ?? "").companions as
        | Record<string, unknown>[]
        | undefined;

    it("is written into the declared companion, as the template gives it", () => {
      const generation = at("paperless-ngx", "0.2.15", withCommand());
      expect(declaredApp(generation.declared).companions).toEqual([
        {
          name: "broker",
          image: entryOf("paperless-ngx").template.images.broker,
          memoryMb: 64,
          command: COMMAND,
          envFrom: ["PAPERLESS_EMAIL_HOST"],
        },
      ]);
      expect(codes(generation)).toEqual(["G11"]);
      fits(generation);
    });

    it("comes after the memory and before the variables, in the core's order", () => {
      const [companion] = companionsInFile(at("paperless-ngx", "0.2.15", withCommand())) ?? [];
      expect(Object.keys(companion ?? {})).toEqual([
        "name",
        "image",
        "memoryMb",
        "command",
        "envFrom",
      ]);
    });

    it("fits the core's 0.2.15 schema at its limits: 64 arguments of 512 characters", () => {
      const longest = Array.from({ length: 64 }, (_, i) => `${i}`.padEnd(512, "a"));
      const generation = at("paperless-ngx", "0.2.15", withCommand(longest));
      expect(declaredApp(generation.declared).companions?.[0]?.command).toEqual(longest);
      fits(generation);
    });

    it("isn't written below 0.2.15 or without a version, where no companion is", () => {
      const before = at("paperless-ngx", undefined, withCommand());
      expect(before.declared).not.toHaveProperty("companions");
      expect(before.files["opscrew/declared.yaml"]).not.toContain("--appendonly");
      expect(coreCheck(before.declared)).toEqual({ ok: true });
      expect(at("paperless-ngx", "0.2.14", withCommand())).toEqual(before);
    });

    it("is left out of a companion without one", () => {
      const generation = at("paperless-ngx", "0.2.15", (t) => {
        withCommand()(t);
        for (const companion of t.companions ?? []) delete companion.command;
      });
      expect(declaredApp(generation.declared).companions?.[0]).not.toHaveProperty("command");
      fits(generation);
    });

    it("changes the output's SHA-256", () => {
      const one = at("paperless-ngx", "0.2.15", withCommand(["--appendonly", "yes"]));
      const two = at("paperless-ngx", "0.2.15", withCommand(["--appendonly", "no"]));
      expect(one.sha256).not.toBe(two.sha256);
    });
  });

  describe("a game's console and RCON", () => {
    const linuxgsm = (t: Template) => {
      t.game = { console: "linuxgsm" };
    };
    // LinuxGSM's own check needs its console.
    const rcon = (t: Template) => {
      delete t.healthCheck;
      t.game = { console: "rcon", rcon: { port: 25575, passwordVar: "RCON_PASSWORD" } };
    };

    it("is written as the declared app's last key, as the template gives it", () => {
      const generation = at("game-mcb", "0.2.15", linuxgsm);
      expect(declaredApp(generation.declared).game).toEqual({ console: "linuxgsm" });
      const file = parse(generation.files["opscrew/declared.yaml"] ?? "");
      expect(Object.keys(file).at(-1)).toBe("game");
      fits(generation);
    });

    it("writes `rcon` with `console: rcon` and deep-copies it so mutating output leaves the template alone", () => {
      const entry = entryOf("game-mcb");
      const t = structuredClone(entry.template);
      rcon(t);
      const generation = ok(
        generate(t, entry.files, entry.sampleInputs, { ...CATALOG, coreVersion: "0.2.15" }),
      );
      expect(declaredApp(generation.declared).game).toEqual({
        console: "rcon",
        rcon: { port: 25575, passwordVar: "RCON_PASSWORD" },
      });
      fits(generation);
      const declared = declaredApp(generation.declared);
      if (declared.game?.rcon !== undefined) {
        declared.game.console = "attach";
        declared.game.rcon.port = 12345;
      }
      expect(t.game).toEqual({
        console: "rcon",
        rcon: { port: 25575, passwordVar: "RCON_PASSWORD" },
      });
    });

    it("writes `rcon.commands` from 0.2.18, and below it what it wrote without", () => {
      const answers = (t: Template) => {
        t.game = {
          console: "linuxgsm",
          rcon: { port: 25575, passwordVar: "RCON_PASSWORD", commands: true },
        };
      };
      const generation = at("game-mcb", "0.2.18", answers);
      expect(declaredApp(generation.declared).game).toEqual({
        console: "linuxgsm",
        rcon: { port: 25575, passwordVar: "RCON_PASSWORD", commands: true },
      });
      // OpsCrew makes the password: nothing else is asked for, and the port isn't published.
      expect(generation.generatedSecrets).not.toContain("RCON_PASSWORD");
      expect(JSON.stringify(declaredApp(generation.declared).app)).not.toContain("RCON_PASSWORD");
      expect(generation.requirements.ports?.map((p) => p.port)).not.toContain(25575);
      const file = parse(generation.files["opscrew/declared.yaml"] ?? "");
      expect(file).toEqual(generation.declared);
      expect(coreCheck(file, "0.2.18")).toEqual({ ok: true });
      expect(at("game-mcb", "0.2.17", answers)).toEqual(at("game-mcb", "0.2.17", linuxgsm));

      // `zeroId` is written with it, and changes nothing below that.
      const zeroId = (t: Template) => {
        answers(t);
        if (t.game?.rcon !== undefined) t.game.rcon.zeroId = true;
      };
      const zero = at("game-mcb", "0.2.18", zeroId);
      expect(declaredApp(zero.declared).game).toEqual({
        console: "linuxgsm",
        rcon: { port: 25575, passwordVar: "RCON_PASSWORD", commands: true, zeroId: true },
      });
      expect(coreCheck(parse(zero.files["opscrew/declared.yaml"] ?? ""), "0.2.18")).toEqual({
        ok: true,
      });
      expect(at("game-mcb", "0.2.17", zeroId)).toEqual(at("game-mcb", "0.2.17", linuxgsm));
    });

    it("is left out of a template without one", () => {
      const generation = at("game-mcb", "0.2.15", (t) => {
        delete t.healthCheck;
        delete t.game;
      });
      expect(generation.declared).not.toHaveProperty("game");
      fits(generation);
    });

    it("isn't written below 0.2.15 or without a version, whose schema lacks it", () => {
      const before = at("game-mcb", undefined, linuxgsm);
      expect(before.declared).not.toHaveProperty("game");
      expect(coreCheck(before.declared)).toEqual({ ok: true });
      expect(at("game-mcb", "0.2.14", linuxgsm)).toEqual(before);
    });

    it("changes the output's SHA-256", () => {
      const attach = at("game-mcb", "0.2.15", (t) => {
        delete t.healthCheck;
        t.game = { console: "attach" };
      });
      expect(attach.sha256).not.toBe(at("game-mcb", "0.2.15", linuxgsm).sha256);
      expect(at("game-mcb", "0.2.15", rcon).sha256).not.toBe(
        at("game-mcb", "0.2.15", linuxgsm).sha256,
      );
    });
  });

  describe("the version gate", () => {
    const cases: [string, (t: Template) => void][] = [
      ["game-mcb", () => {}],
      ["immich", () => {}],
      ["mail-stack", mailcow("all")],
    ];

    it.each(cases)(
      "leaves %s's output as it was without a version, or below 0.2.15",
      (id, change) => {
        const before = at(id, undefined, change);
        expect(declaredApp(before.declared).app).not.toHaveProperty("publicPorts");
        expect(declaredApp(before.declared).storage).not.toHaveProperty("volumes");
        expect(before.declared).not.toHaveProperty("companions");
        expect(before.declared).not.toHaveProperty("game");
        expect(coreCheck(before.declared)).toEqual({ ok: true });
        for (const version of ["0.2.14", "0.1.99", "0.0.0"]) {
          expect(at(id, version, change)).toEqual(before);
        }
      },
    );

    it("reports today's blockers without a version", () => {
      expect(codes(at("game-mcb", undefined))).toEqual(["G3", "G8"]);
      expect(codes(at("immich", undefined))).toEqual(["G4", "G6"]);
      expect(codes(at("mail-stack", undefined, mailcow("all")))).toEqual(["G3", "G4", "G6"]);
    });

    it.each(["0.2.15", "0.2.16", "0.3.0", "1.0.0", "0.10.0"])(
      "writes the parts for %s",
      (version) => {
        expect(at("mail-stack", version, mailcow("all")).blockers).toEqual([]);
      },
    );

    it("gives the same bytes on both sides to a template without these parts", () => {
      const t = changed((t) => {
        delete t.ports;
      });
      const at015 = ok(generate(t, files, sampleInputs, { ...CATALOG, coreVersion: "0.2.15" }));
      expect(at015.sha256).toBe(run(t).sha256);
    });

    it.each(["latest", "0.2", "v0.2.15", "0.2.15-rc.1", ""])(
      "refuses the core version %j",
      (version) => {
        expect(
          generate(template, files, sampleInputs, { ...CATALOG, coreVersion: version }),
        ).toEqual({
          ok: false,
          problems: [{ path: "coreVersion", message: expect.stringMatching(/such as `0\.2\.15`/) }],
        });
      },
    );

    it("names the first core release of each part", () => {
      expect(CORE_DEPLOYS).toEqual({
        publicPorts: "0.2.15",
        volumes: "0.2.15",
        companions: "0.2.15",
        capAdd: "0.2.15",
        healthStart: "0.2.15",
        gameHealth: "0.2.18",
        game: "0.2.15",
        linuxgsm: "0.2.16",
        gameQuery: "0.2.18",
        gameRcon: "0.2.18",
        rconCommands: "0.2.18",
        mailcow: "0.2.18",
        single: "0.2.18",
        streaming: "0.2.18",
        probeRule: "0.2.18",
        healthTimeout: "0.2.18",
        ownDatabase: "0.2.18",
      });
    });

    it("gives blockers() the generation's blockers on both sides", () => {
      const entry = entryOf("mail-stack");
      for (const coreVersion of [undefined, "0.2.14", "0.2.15"]) {
        const t = structuredClone(entry.template);
        mailcow(["postfix"])(t);
        expect(blockers(t, entry.files, { coreVersion })).toEqual(
          at("mail-stack", coreVersion, mailcow(["postfix"])).blockers,
        );
      }
    });
  });

  describe("one copy at a time and the probe rule (`web.single`, `web.probeRule`)", () => {
    const both = (t: Template) => {
      if (t.web !== undefined) Object.assign(t.web, { single: true, probeRule: "root" });
    };

    it("are the core's `app.single` and `security.probeRule` from 0.2.18", () => {
      const generation = at("paperless-ngx", "0.2.18", both);
      const file = parse(generation.files["opscrew/declared.yaml"] ?? "");
      expect(file.app.single).toBe(true);
      expect(file.security).toEqual({ probeRule: "root" });
      expect(coreCheck(file, "0.2.18")).toEqual({ ok: true });
      expect(codes(generation)).toEqual([]);
    });

    it("are left out before it, where only `single` blocks the deploy", () => {
      const generation = at("paperless-ngx", "0.2.17", both);
      const file = parse(generation.files["opscrew/declared.yaml"] ?? "");
      expect(file.app).not.toHaveProperty("single");
      expect(file).not.toHaveProperty("security");
      expect(coreCheck(file, "0.2.17")).toEqual({ ok: true });
      expect(codes(generation)).toEqual(["G11"]);
      const probeOnly = at("paperless-ngx", "0.2.17", (t) => {
        if (t.web !== undefined) {
          delete t.web.single;
          t.web.probeRule = "root";
        }
      });
      expect(codes(probeOnly)).toEqual([]);
    });

    it("are absent from an app that asks for neither", () => {
      const { declared } = at("paperless-ngx", "0.2.18", (t) => {
        if (t.web !== undefined) delete t.web.single;
      });
      expect(declaredApp(declared).app).not.toHaveProperty("single");
      expect(declared).not.toHaveProperty("security");
    });
  });

  it("writes the core's `app.streaming` from 0.2.18, and leaves it out before without a blocker", () => {
    const stream = (t: Template) => {
      if (t.web !== undefined) t.web.streaming = true;
    };
    const now = at("icecast", "0.2.18", stream);
    expect(declaredApp(now.declared).app.streaming).toBe(true);
    expect(coreCheck(now.declared, "0.2.18")).toEqual({ ok: true });
    const older = at("icecast", "0.2.17", stream);
    expect(declaredApp(older.declared).app).not.toHaveProperty("streaming");
    expect(codes(older)).toEqual([]);
  });

  describe("an app's own database and a slow start, from core 0.2.18", () => {
    const own = (t: Template) => {
      if (t.web !== undefined) t.web.healthTimeoutSeconds = 300;
      t.dependsOn = ["broker"];
      for (const c of t.companions ?? []) c.shmSizeMb = 128;
      for (const f of t.storage ?? []) f.snapshot = f.image === "broker" ? "stopped" : "live";
    };
    const snapshots = (generation: Generation) => volumesOf(generation).map((v) => v.snapshot);
    const own018 = () => {
      const entry = entryOf("paperless-ngx");
      const t = structuredClone(entry.template);
      own(t);
      return (target?: "server" | "portainer") =>
        generate(t, entry.files, entry.sampleInputs, {
          ...CATALOG,
          coreVersion: "0.2.18",
          ...(target && { target }),
        });
    };
    const on = (target: "server" | "portainer") => ok(own018()(target));

    it("writes the core's fields", () => {
      const generation = on("server");
      const { app, companions } = declaredApp(generation.declared);
      expect(app).toMatchObject({ healthTimeoutSeconds: 300, dependsOn: ["broker"] });
      expect(companions?.map((c) => c.shmSizeMb)).toEqual([128]);
      expect(snapshots(generation)).toEqual(["live", "stopped"]);
      expect(coreCheck(generation.declared, "0.2.18")).toEqual({ ok: true });
    });

    it("leaves them out for an older core, without a blocker", () => {
      const older = at("paperless-ngx", "0.2.17", own);
      expect(older.declared).toEqual(
        at("paperless-ngx", "0.2.17", (t) => {
          if (t.web !== undefined) delete t.web.healthTimeoutSeconds;
        }).declared,
      );
      expect(codes(older)).toEqual(["G11"]);
    });

    it("keeps an app's only folder as `storage.files`, on the same Docker volume, whatever its `snapshot`", () => {
      const only = (coreVersion: string, snapshot?: "live" | "stopped" | "none") =>
        at("example-bot", coreVersion, (t) => {
          t.targets = ["server"];
          for (const f of t.storage ?? []) {
            delete f.snapshot;
            if (snapshot !== undefined) f.snapshot = snapshot;
          }
        });
      const files = { dir: "data" };
      for (const snapshot of [undefined, "live", "stopped", "none"] as const) {
        const now = only("0.2.18", snapshot);
        expect(declaredApp(now.declared).storage).toEqual({
          files: { ...files, ...(snapshot && { snapshot }) },
        });
        expect(coreCheck(now.declared, "0.2.18")).toEqual({ ok: true });
        expect(declaredApp(only("0.2.17", snapshot).declared).storage).toEqual({ files });
      }
    });

    it("copies an only folder while the app runs on a Portainer when the template says so", () => {
      const on = (target: "server" | "portainer", snapshotOnPortainer?: "live") => {
        const entry = entryOf("example-bot");
        const t = structuredClone(entry.template);
        t.targets = ["server", "portainer"];
        for (const f of t.storage ?? [])
          Object.assign(f, { snapshot: "stopped", snapshotOnPortainer });
        const generation = ok(
          generate(t, entry.files, entry.sampleInputs, {
            ...CATALOG,
            coreVersion: "0.2.18",
            target,
          }),
        );
        return declaredApp(generation.declared).storage;
      };
      expect(on("server", "live")).toEqual({ files: { dir: "data", snapshot: "stopped" } });
      expect(on("portainer", "live")).toEqual({ files: { dir: "data", snapshot: "live" } });
      expect(on("portainer")).toEqual({ files: { dir: "data", snapshot: "none" } });
    });

    it("copies nothing that needs a stop on a Portainer, which the core refuses there", () => {
      const entry = entryOf("paperless-ngx");
      const t = structuredClone(entry.template);
      own(t);
      expect(snapshots(on("portainer"))).toEqual(["live", "none"]);
      // Either guess would be wrong on the other target, so a caller that forgets it is told.
      expect(own018()()).toEqual({
        ok: false,
        problems: [
          {
            path: "target",
            message:
              "is missing: this template's snapshots differ by target. Give one of: server, portainer",
          },
        ],
      });
      t.targets = ["server"];
      expect(
        generate(t, entry.files, entry.sampleInputs, { ...CATALOG, target: "portainer" }),
      ).toEqual({ ok: false, problems: [{ path: "target", message: "must be one of: server" }] });
    });
  });

  describe("the app's added capabilities (`app.capAdd`)", () => {
    const withCaps = (t: Template) => {
      t.app = { capAdd: ["SETUID", "SETGID"] };
    };
    const appInFile = (generation: Generation) =>
      parse(generation.files["opscrew/declared.yaml"] ?? "").app as Record<string, unknown>;

    it("is written into the declared app as the template gives it, from core 0.2.15", () => {
      const generation = at("paperless-ngx", "0.2.15", withCaps);
      expect(declaredApp(generation.declared).app.capAdd).toEqual(["SETUID", "SETGID"]);
      expect(generation.files["opscrew/declared.yaml"]).toContain(
        "  capAdd:\n    - SETUID\n    - SETGID\n",
      );
      fits(generation);
    });

    it("comes after the body limit and before the variables, in the core's order", () => {
      const keys = Object.keys(appInFile(at("paperless-ngx", "0.2.15", withCaps)));
      expect(keys.slice(keys.indexOf("maxBodyMb"))).toEqual([
        "maxBodyMb",
        "capAdd",
        "env",
        "build",
      ]);
    });

    it("fits the core's 0.2.15 schema with the whole allowlist, on an app without a web process", () => {
      const all = [
        "CHOWN",
        "SETUID",
        "SETGID",
        "DAC_OVERRIDE",
        "NET_BIND_SERVICE",
        "FOWNER",
        "FSETID",
        "KILL",
      ] as const;
      const generation = at("game-mcb", "0.2.15", (t) => {
        t.app = { capAdd: [...all] };
      });
      expect(declaredApp(generation.declared).app.capAdd).toEqual(all);
      fits(generation);
    });

    it.each([undefined, "0.2.14"])(
      "isn't written for core %s, whose declared app has no such field",
      (coreVersion) => {
        const generation = at("paperless-ngx", coreVersion, withCaps);
        expect(declaredApp(generation.declared).app).not.toHaveProperty("capAdd");
        expect(appInFile(generation)).not.toHaveProperty("capAdd");
        expect(coreCheck(parse(generation.files["opscrew/declared.yaml"] ?? ""), CORE_TAG)).toEqual(
          { ok: true },
        );
      },
    );

    it("has no G8 blocker from core 0.2.15, which writes it", () => {
      expect(codes(at("paperless-ngx", "0.2.15", withCaps))).not.toContain("G8");
      expect(
        blockers(withCapsTemplate(), entryOf("paperless-ngx").files, { coreVersion: "0.2.15" }),
      ).not.toContainEqual(expect.objectContaining({ code: "G8" }));
    });

    it.each([undefined, "0.2.14"])(
      "keeps a G8 blocker for core %s, naming the capabilities in the template's order",
      (coreVersion) => {
        const generation = at("paperless-ngx", coreVersion, (t) => {
          t.app = { capAdd: ["SETUID", "CHOWN"] };
        });
        expect(generation.blockers.filter((blocker) => blocker.code === "G8")).toEqual([
          {
            code: "G8",
            message:
              "The core gives the app's container back no Linux capability; this template needs SETUID, CHOWN.",
            capabilities: ["SETUID", "CHOWN"],
          },
        ]);
        expect(
          blockers(withCapsTemplate(), entryOf("paperless-ngx").files, { coreVersion }),
        ).toContainEqual(
          expect.objectContaining({ code: "G8", capabilities: ["SETUID", "SETGID"] }),
        );
      },
    );

    it("has no G8 blocker for a template without it, on any core", () => {
      for (const coreVersion of [undefined, "0.2.14", "0.2.15"]) {
        expect(codes(at("paperless-ngx", coreVersion))).not.toContain("G8");
      }
    });

    /** paperless-ngx with `withCaps` applied. */
    function withCapsTemplate(): Template {
      const t = structuredClone(entryOf("paperless-ngx").template);
      withCaps(t);
      return t;
    }

    it("leaves a template without it as it was", () => {
      expect(declaredApp(at("paperless-ngx", "0.2.15").declared).app).not.toHaveProperty("capAdd");
    });
  });
});

/** `value` with every object's keys sorted, recursively. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}
