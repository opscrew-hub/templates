import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { fixtureTree } from "./__fixtures__/catalog";
import { type Generation, type GenerationResult, generate, sha256Hex } from "./generate";
import type { GenerationInputs } from "./inputs";
import type { Template } from "./template";
import { validateCatalog } from "./validate";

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
  return generation.plan.app.env.find((entry) => entry.name === name);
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
        "COPY --from=build /build/config.php /srv/app/config.php",
        "",
      ].join("\n"),
    );
    expect(Object.values(out).join("\n")).not.toContain("{{");
  });

  it("copies the other starter files as they are", () => {
    expect(run().files["config.php"]).toBe(files["config.php"]);
  });

  it("gives a template without its own Dockerfile one that runs its app image", () => {
    const out = run(template, sampleInputs, { "config.php": "<?php\n" }).files;
    expect(out).toEqual({ Dockerfile: `FROM ${APP}\n`, "config.php": "<?php\n" });
  });

  it("writes LF line ends", () => {
    const out = run(template, sampleInputs, { Dockerfile: "FROM {{image:app}}\r\nUSER 1000\r\n" });
    expect(out.files.Dockerfile).toBe(`FROM ${APP}\nUSER 1000\n`);
  });

  it("lists the files in path order", () => {
    const out = run(template, sampleInputs, { "z.txt": "z\n", "a/b.txt": "b\n" }).files;
    expect(Object.keys(out)).toEqual(["Dockerfile", "a/b.txt", "z.txt"]);
  });
});

describe("generate: the plan's app", () => {
  it("maps `web` to the app's port, health route and body limit", () => {
    const { app } = run().plan;
    expect([app.port, app.healthPath, app.maxBodyMb]).toEqual([8080, "/health", 64]);
  });

  it("leaves the body limit to the core when the template sets none", () => {
    const t = changed((t) => {
      if (t.web !== undefined) delete t.web.maxBodyMb;
    });
    expect(run(t).plan.app).not.toHaveProperty("maxBodyMb");
  });

  it("gives the app the recommended memory", () => {
    expect(run().plan.app.memoryMb).toBe(1024);
  });

  it("builds from the starter Dockerfile, naming the template", () => {
    expect(run().plan.app.build).toEqual({
      builder: "own-dockerfile",
      chosen: "user",
      reason:
        "The Sample app template (sample-app 1.2.3) runs its pinned image from this starter Dockerfile.",
      runtime: { language: "other" },
      probe: "none",
      workdir: "/srv/app",
    });
  });

  it("maps the release command", () => {
    expect(run().plan.app.releaseCommand).toBe("php migrate.php");
    const t = changed((t) => {
      delete t.releaseCommand;
    });
    expect(run(t).plan.app).not.toHaveProperty("releaseCommand");
  });
});

describe("generate: the variables", () => {
  it("lists each setting's variable, not secret, from the user", () => {
    const generation = run();
    for (const name of ["SITE_TITLE", "SITE_URL", "PAGE_SIZE", "OPEN_SIGNUP", "ADMIN_EMAIL"]) {
      expect(envOf(generation, name)).toEqual({ name, secret: false, source: "user" });
    }
  });

  it("marks a setting without a value optional, so provision may leave it unset", () => {
    const generation = run();
    expect(envOf(generation, "CDN_HOST")).toEqual({
      name: "CDN_HOST",
      secret: false,
      source: "user",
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

  it("lists each secret's variable as a secret, from its source, with no value", () => {
    const generation = run();
    expect(envOf(generation, "APP_KEY")).toEqual({
      name: "APP_KEY",
      secret: true,
      source: "generated",
    });
    expect(envOf(generation, "API_TOKEN")).toEqual({
      name: "API_TOKEN",
      secret: true,
      source: "user",
    });
    expect(generation.variables).not.toHaveProperty("APP_KEY");
    expect(generation.variables).not.toHaveProperty("API_TOKEN");
  });

  it("lists the variables in the template's order: settings, secrets, then SMTP", () => {
    expect(run().plan.app.env.map((entry) => entry.name)).toEqual([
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
});

describe("generate: SMTP", () => {
  const relay = { host: "smtp.example.com", port: 587, tls: "starttls", from: "site@example.com" };

  it("maps the SMTP settings to the template's variables, the login as a user's secrets", () => {
    const generation = run();
    for (const name of ["SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "MAIL_FROM"]) {
      expect(envOf(generation, name)).toEqual({ name, secret: false, source: "user" });
    }
    for (const name of ["SMTP_USER", "SMTP_PASSWORD"]) {
      expect(envOf(generation, name)).toEqual({
        name,
        secret: true,
        source: "user",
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
      source: "user",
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
    expect(generation.plan.app.env.map((entry) => entry.name)).toEqual(
      expect.not.arrayContaining(["SMTP_USER", "SMTP_PASSWORD"]),
    );
  });

  it("leaves SMTP out when the app's need is optional and no SMTP is given", () => {
    const { smtp: _, ...inputs } = sampleInputs;
    const generation = run(template, inputs);
    expect(generation.plan.app.env.map((entry) => entry.name)).not.toContain("SMTP_HOST");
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
  it("maps each service with its reason and licence", () => {
    expect(run().plan.services).toEqual([
      {
        kind: "mariadb",
        version: "11.4",
        memoryMb: 512,
        reason: "Sample app needs mariadb.",
        licence: "GPL-2.0-only",
      },
    ]);
  });

  it("maps each worker as the user's", () => {
    expect(run().plan.processes.workers).toEqual([
      { name: "queue", command: "php worker.php", source: "user", memoryMb: 256 },
    ]);
  });

  it("gives empty lists for a template without services or workers", () => {
    const t = changed((t) => {
      delete t.services;
      delete t.workers;
    });
    expect(run(t).plan.services).toEqual([]);
    expect(run(t).plan.processes.workers).toEqual([]);
  });

  it("maps the storage folder relative to the working folder", () => {
    expect(run().plan.storage).toEqual({ files: { dir: "data" } });
    const t = changed((t) => {
      delete t.storage;
    });
    expect(run(t).plan).not.toHaveProperty("storage");
  });
});

describe("generate: blockers", () => {
  const codes = (generation: Generation) => generation.blockers.map((blocker) => blocker.code);

  it("always has G1, in a plain sentence naming what the core lacks", () => {
    const t = changed((t) => {
      delete t.ports;
    });
    expect(run(t).blockers).toEqual([
      { code: "G1", message: expect.stringMatching(/declared app as design input/) },
    ]);
  });

  it("has G3 for public ports, naming them", () => {
    const generation = run();
    expect(codes(generation)).toEqual(["G1", "G3"]);
    expect(generation.blockers[1]?.message).toMatch(/no other public port.*2525\/tcp/);
  });

  it("has G4 for more than one storage folder, mapping the first", () => {
    const t = changed((t) => {
      t.storage?.push({ path: "/srv/app/cache", purpose: "Cache." });
    });
    const generation = run(t);
    expect(codes(generation)).toEqual(["G1", "G3", "G4"]);
    expect(generation.blockers[2]?.message).toMatch(
      /one persistent folder.*`\/srv\/app\/data`, `\/srv\/app\/cache`/,
    );
    expect(generation.blockers[2]).toEqual({
      code: "G4",
      message: expect.any(String),
      folders: ["/srv/app/data", "/srv/app/cache"],
    });
    expect(generation.plan.storage).toEqual({ files: { dir: "data" } });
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
      expect(codes(generation)).toEqual(["G1", "G3", "G6"]);
      expect(generation.blockers[2]?.message).toMatch(/other image.*`sidecar`/);
      expect(generation.blockers[2]?.message).not.toMatch(/builder/);
      expect(generation.blockers[2]).toEqual({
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
      expect(codes(run(withSidecar(), sampleInputs, starter))).toEqual(["G1", "G3", "G6"]);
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

  it("has G7 without `web`, leaving the port and health route out", () => {
    const t = changed((t) => {
      delete t.web;
    });
    const generation = run(t);
    expect(codes(generation)).toEqual(["G1", "G3", "G7"]);
    expect(generation.blockers[2]?.message).toMatch(/web process/);
    expect(generation.plan.app).not.toHaveProperty("port");
    expect(generation.plan.app).not.toHaveProperty("healthPath");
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
