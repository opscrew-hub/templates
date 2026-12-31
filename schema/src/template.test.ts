import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { bytes, fixtureTemplate, fixtureTree } from "./__fixtures__/catalog";
import { fakeSecret } from "./__fixtures__/fake-secrets";
import {
  CAP_ADD_ALLOWLIST,
  CAP_ADD_KEPT_ON,
  gameControlContextFor,
  POSTGRES_EXTENSIONS,
  relativeToWorkdir,
  SHARED_ACTIONS,
  TemplateSchema,
} from "./template";
import { validateCatalog } from "./validate";

// biome-ignore lint/suspicious/noExplicitAny: tests change the parsed YAML freely.
function problems(template: any): string[] {
  const result = TemplateSchema.safeParse(template);
  return result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

describe("TemplateSchema", () => {
  it("takes the fixture template, every field included", () => {
    expect(problems(fixtureTemplate())).toEqual([]);
  });

  it("takes a template with only the required fields", () => {
    const t = fixtureTemplate();
    for (const field of [
      "web",
      "ports",
      "storage",
      "services",
      "workers",
      "settings",
      "secrets",
      "smtp",
      "provides",
      "mail",
      "extensions",
      "releaseCommand",
    ]) {
      delete t[field];
    }
    t.actions = ["deploy"];
    expect(problems(t)).toEqual([]);
  });

  it("takes SMTP for other apps on either port, and refuses it with neither", () => {
    const withSmtp = (smtp: Record<string, number>) => ({
      ...fixtureTemplate(),
      provides: { smtp },
    });
    expect(problems(withSmtp({ implicitTls: 465 }))).toEqual([]);
    expect(problems(withSmtp({ submission: 587 }))).toEqual([]);
    expect(problems(withSmtp({ submission: 587, implicitTls: 465 }))).toEqual([]);
    expect(problems(withSmtp({})).join(" ")).toContain("at least one of");
  });

  it("refuses a field it doesn't know", () => {
    expect(problems({ ...fixtureTemplate(), colour: "blue" })).not.toEqual([]);
  });

  describe("the id", () => {
    it.each(["a", "Sample", "1sample", "sample_app", "sample.app", `s${"a".repeat(41)}`])(
      "refuses %s",
      (id) => {
        expect(problems({ ...fixtureTemplate(), id })[0]).toMatch(/^id: /);
      },
    );

    it.each(["ab", "stalwart-mail", `s${"a".repeat(40)}`])("takes %s", (id) => {
      expect(problems({ ...fixtureTemplate(), id })).toEqual([]);
    });
  });

  describe("the release notes and upgrade note", () => {
    const releaseNotes = "https://example.org/releases/1.2.3";
    const upgradeNote = "Run the database migration once after the first deploy of this version.";

    it("takes both, and a template without them", () => {
      expect(problems({ ...fixtureTemplate(), releaseNotes, upgradeNote })).toEqual([]);
      const t = fixtureTemplate();
      delete t.releaseNotes;
      delete t.upgradeNote;
      expect(problems(t)).toEqual([]);
    });

    it.each(["http://example.org/releases/1.2.3", "ftp://example.org/notes", "releases/1.2.3"])(
      "refuses release notes at %s",
      (link) => {
        expect(problems({ ...fixtureTemplate(), releaseNotes: link })).toEqual([
          "releaseNotes: must be an https:// address",
        ]);
      },
    );

    it("takes a note of 600 characters and refuses one of 601", () => {
      expect(problems({ ...fixtureTemplate(), upgradeNote: "a".repeat(600) })).toEqual([]);
      expect(problems({ ...fixtureTemplate(), upgradeNote: "a".repeat(601) })).toEqual([
        "upgradeNote: must be at most 600 characters",
      ]);
    });

    it.each([
      ["a line break", `${upgradeNote}\nThen restart.`],
      ["a carriage return", `${upgradeNote}\r\nThen restart.`],
      ["a blank line", `${upgradeNote}\n\nThen restart.`],
    ])("refuses a note with %s", (_, note) => {
      expect(problems({ ...fixtureTemplate(), upgradeNote: note })).toEqual([
        "upgradeNote: must not hold control characters such as line breaks or tabs",
      ]);
    });

    it("refuses an empty note", () => {
      expect(problems({ ...fixtureTemplate(), upgradeNote: "" })).not.toEqual([]);
    });

    it("refuses a secret-shaped note, without repeating it", async () => {
      const secret = fakeSecret("github-token");
      const template = { ...fixtureTemplate(), upgradeNote: `Set the token to ${secret} first.` };
      const files = await fixtureTree();
      files.set("templates/sample-app/template.yaml", bytes(stringify(template)));
      const result = validateCatalog(files);
      expect(result.ok).toBe(false);
      expect(result.ok ? [] : result.problems).toContainEqual({
        path: "templates/sample-app/template.yaml",
        message: expect.stringMatching(/^upgradeNote looks like a GitHub token/),
      });
      expect(JSON.stringify(result)).not.toContain(secret);
    });

    it("refuses secret-shaped release notes, without repeating them", async () => {
      const secret = fakeSecret("github-token");
      const template = { ...fixtureTemplate(), releaseNotes: `https://example.org/?t=${secret}` };
      const files = await fixtureTree();
      files.set("templates/sample-app/template.yaml", bytes(stringify(template)));
      const result = validateCatalog(files);
      expect(result.ok ? [] : result.problems).toContainEqual({
        path: "templates/sample-app/template.yaml",
        message: expect.stringMatching(/^releaseNotes looks like a GitHub token/),
      });
      expect(JSON.stringify(result)).not.toContain(secret);
    });
  });

  describe("the images", () => {
    it("refuses a template without an app image", () => {
      const t = fixtureTemplate();
      delete t.images.app;
      expect(problems(t).join("\n")).toMatch(/^images: .*app/);
    });

    it.each([
      ["upper-case hex", `sha256:${"0123456789ABCDEF".repeat(4)}`],
      ["too short", `sha256:${"0123456789abcdef".repeat(3)}`],
      ["another algorithm", `sha512:${"0123456789abcdef".repeat(4)}`],
      ["a tag", "latest"],
    ])("refuses a digest that is %s", (_, digest) => {
      const t = fixtureTemplate();
      t.images.app.digest = digest;
      expect(problems(t)[0]).toMatch(/^images\.app\.digest: /);
    });

    it.each(["Example/App", "example.org/app:1.0", "example.org/app@sha256", "app name"])(
      "refuses the repository %s",
      (repository) => {
        const t = fixtureTemplate();
        t.images.app.repository = repository;
        expect(problems(t)[0]).toMatch(/^images\.app\.repository: /);
      },
    );
  });

  describe("variable names", () => {
    it.each([
      ["a setting's", (t: Record<string, never>, env: string) => setAt(t, "settings.0.env", env)],
      ["a secret's", (t: Record<string, never>, env: string) => setAt(t, "secrets.0.env", env)],
      ["SMTP's", (t: Record<string, never>, env: string) => setAt(t, "smtp.env.from", env)],
    ])("refuses %s name that the core refuses", (_, set) => {
      for (const env of ["1SITE", "SITE-TITLE", "SITE TITLE", ""]) {
        const t = fixtureTemplate();
        set(t, env);
        expect(problems(t)).not.toEqual([]);
      }
    });

    it.each([
      ["a setting and a secret", "settings.1.env", "secrets.0.env"],
      ["a setting and SMTP", "settings.1.env", "smtp.env.host"],
      ["a secret and SMTP", "secrets.1.env", "smtp.env.password"],
      ["two settings", "settings.1.env", "settings.2.env"],
    ])("refuses a name used twice by %s", (_, first, second) => {
      const t = fixtureTemplate();
      setAt(t, first, "SHARED_NAME");
      setAt(t, second, "SHARED_NAME");
      expect(problems(t).join("\n")).toMatch(/SHARED_NAME.*twice/);
    });
  });

  describe("services and workers", () => {
    it.each(["sqlite", "postgresql", "s3", "email"])("refuses the service kind %s", (kind) => {
      const t = fixtureTemplate();
      t.services[0].kind = kind;
      expect(problems(t)[0]).toMatch(/^services\.0\.kind: /);
    });

    it("takes the 5 to 600 seconds the core gives a worker to stop", () => {
      const withGrace = (stopGraceSeconds: number) => {
        const t = fixtureTemplate();
        t.workers[0].stopGraceSeconds = stopGraceSeconds;
        return problems(t);
      };
      expect([withGrace(5), withGrace(600)]).toEqual([[], []]);
      for (const seconds of [4, 601, 30.5]) {
        expect(withGrace(seconds)[0]).toMatch(/^workers\.0\.stopGraceSeconds: /);
      }
    });

    /** The fixture template with only this service. */
    const withService = (service: Record<string, unknown>) => ({
      ...fixtureTemplate(),
      services: [{ memoryMb: 256, licence: "Example", ...service }],
      workers: [],
    });

    it.each(["valkey", "redis", "dragonfly"])("takes %s as a cache or a queue", (kind) => {
      for (const mode of ["cache", "queue"]) {
        expect(problems(withService({ kind, options: { mode } }))).toEqual([]);
      }
      for (const options of [undefined, {}]) {
        expect(problems(withService({ kind, options }))).toEqual([
          `services.0.options.mode: is missing: ${kind} runs as a \`cache\` or a \`queue\``,
        ]);
      }
      expect(problems(withService({ kind, options: { mode: "both" } }))[0]).toMatch(
        /^services\.0\.options\.mode: /,
      );
    });

    it("takes exactly the PostgreSQL extensions the core's 0.2.17 takes", () => {
      const core = readFileSync(
        new URL("../../scripts/__fixtures__/core/0.2.17/declared.schema.json", import.meta.url),
        "utf8",
      );
      const names: string[] = [];
      JSON.parse(core, (key, value) => {
        if (key === "enum" && Array.isArray(value) && value.includes("pgcrypto")) {
          names.push(...value);
        }
        return value;
      });
      expect(new Set(names).size).toBeGreaterThan(20);
      expect(POSTGRES_EXTENSIONS).toEqual([...new Set(names)]);
      for (const name of names) {
        const service = { kind: "postgres", options: { extensions: [name] } };
        expect(problems(withService(service))).toEqual([]);
      }
    });

    it.each([
      [
        ["timescaledb"],
        /^services\.0\.options\.extensions\.0: isn't an extension OpsCrew installs/,
      ],
      [["VECTOR"], /^services\.0\.options\.extensions\.0: isn't an extension/],
      [["vector", "vector"], /^services\.0\.options\.extensions: names an extension twice/],
      [
        ["postgis_raster", "vector"],
        /^services\.0\.options\.extensions: has both `vector` and PostGIS/,
      ],
      [[], /^services\.0\.options\.extensions: is empty/],
    ])("refuses the extensions %j", (extensions, why) => {
      expect(problems(withService({ kind: "postgres", options: { extensions } }))).toEqual([
        expect.stringMatching(why),
      ]);
    });

    it("refuses an option of another kind, one it doesn't know, and an empty block", () => {
      expect(problems(withService({ kind: "postgres", options: { mode: "cache" } }))).toEqual([
        "services.0.options.mode: isn't for postgres: only valkey, redis and dragonfly have a mode",
      ]);
      expect(
        problems(
          withService({ kind: "valkey", options: { mode: "cache", extensions: ["ltree"] } }),
        ),
      ).toEqual(["services.0.options.extensions: isn't for valkey: only postgres has extensions"]);
      expect(
        problems(withService({ kind: "postgres", options: { logins: "separate" } }))[0],
      ).toMatch(/^services\.0\.options: .*logins/);
      expect(problems(withService({ kind: "mariadb", options: {} }))).toEqual([
        "services.0.options: is empty: remove it",
      ]);
    });

    it("refuses two containers of one name: a service in a mode is named after it", () => {
      const twice = fixtureTemplate();
      twice.services = [
        { kind: "valkey", memoryMb: 256, licence: "BSD-3-Clause", options: { mode: "cache" } },
        { kind: "redis", memoryMb: 256, licence: "AGPL-3.0-only", options: { mode: "cache" } },
      ];
      expect(problems(twice)).toEqual([
        expect.stringMatching(
          /^services\.1: uses the container name `cache` twice.*rename the worker/,
        ),
      ]);
      // The fixture's worker is called `queue`.
      const worker = fixtureTemplate();
      worker.services = [
        { kind: "valkey", memoryMb: 256, licence: "BSD-3-Clause", options: { mode: "queue" } },
      ];
      expect(problems(worker)).toEqual([
        expect.stringMatching(/^workers\.0\.name: uses the container name `queue` twice/),
      ]);
    });

    it.each(["postgres", "mysql", "mariadb", "mongodb"])("takes the service kind %s", (kind) => {
      const t = fixtureTemplate();
      t.services[0].kind = kind;
      expect(problems(t)).toEqual([]);
    });

    it.each(["11.4", "11.4-noble"])(
      "refuses a service version (%s), in a plain sentence: the core chooses it",
      (version) => {
        const t = fixtureTemplate();
        t.services[0].version = version;
        expect(problems(t)).toEqual([
          expect.stringMatching(/^services\.0\.version: .*the core's service catalog chooses/),
        ]);
      },
    );

    it.each(["app", "release", "cron", "proxy", "caddy", "sysctl", "stamp"])(
      "refuses the worker name %s, which the core reserves",
      (name) => {
        const t = fixtureTemplate();
        t.workers[0].name = name;
        expect(problems(t)[0]).toMatch(/^workers\.0\.name: .*OpsCrew uses itself/);
      },
    );

    it.each(["Queue", "1queue", "queue_worker"])("refuses the worker name %s", (name) => {
      const t = fixtureTemplate();
      t.workers[0].name = name;
      expect(problems(t)[0]).toMatch(/^workers\.0\.name: /);
    });

    it("refuses a worker command on two lines", () => {
      const t = fixtureTemplate();
      t.workers[0].command = "php worker.php\nrm -rf /";
      expect(problems(t)[0]).toMatch(/^workers\.0\.command: /);
    });
  });

  describe("resources", () => {
    it("refuses a minimum memory above the recommended one", () => {
      const t = fixtureTemplate();
      t.resources.memoryMb.minimum = 2048;
      expect(problems(t)[0]).toMatch(/^resources\.memoryMb\.minimum: .*recommended/);
    });

    it("takes a minimum equal to the recommended memory", () => {
      const t = fixtureTemplate();
      t.resources.memoryMb.minimum = 1024;
      expect(problems(t)).toEqual([]);
    });
  });

  describe("actions", () => {
    it.each(SHARED_ACTIONS)("takes the shared action %s", (action) => {
      expect(problems({ ...fixtureTemplate(), actions: [action] })).toEqual([]);
    });

    it.each(["start", "Deploy", "notes", "notes.", ".archive", "notes.archive.all"])(
      "refuses %s, neither shared nor an extension's",
      (action) => {
        expect(problems({ ...fixtureTemplate(), actions: ["deploy", action] })[0]).toMatch(
          /^actions\.1: .*neither a shared action/,
        );
      },
    );

    it("refuses an extension's action without that extension's block", () => {
      const t = fixtureTemplate();
      delete t.extensions;
      expect(problems(t)[0]).toMatch(/^actions\.6: .*extensions\.notes/);
    });

    it("refuses an action of another extension than the template's", () => {
      expect(problems({ ...fixtureTemplate(), actions: ["deploy", "other.archive"] })[0]).toMatch(
        /^actions\.1: .*extensions\.other/,
      );
    });
  });

  describe("extension blocks", () => {
    it("takes a block of up to 8 KB as JSON", () => {
      const t = fixtureTemplate();
      // {"text":"…"} is 11 characters around the text.
      t.extensions.notes = { text: "x".repeat(8192 - 11) };
      expect(problems(t)).toEqual([]);
    });

    it("refuses a block over 8 KB as JSON", () => {
      const t = fixtureTemplate();
      t.extensions.notes = { text: "x".repeat(8192 - 10) };
      expect(problems(t)[0]).toMatch(/^extensions\.notes: .*8 KB/);
    });

    it("refuses an extension id that isn't a plain name", () => {
      const t = fixtureTemplate();
      t.extensions = { Notes: {} };
      t.actions = ["deploy"];
      expect(problems(t)).not.toEqual([]);
    });
  });

  describe("settings", () => {
    it("refuses an enum setting without values", () => {
      const t = fixtureTemplate();
      delete t.settings[6].values;
      expect(problems(t)[0]).toMatch(/^settings\.6\.values: /);
    });

    it("refuses values on a setting that isn't an enum", () => {
      const t = fixtureTemplate();
      t.settings[0].values = ["a"];
      expect(problems(t)[0]).toMatch(/^settings\.0\.values: /);
    });

    it.each([
      [0, 3],
      [2, "ten"],
      [3, "no"],
      [4, "not an address"],
      [6, "blue"],
    ])("refuses a default that doesn't fit setting %i's type", (index, value) => {
      const t = fixtureTemplate();
      t.settings[index].default = value;
      expect(problems(t)[0]).toMatch(new RegExp(`^settings\\.${index}\\.default: `));
    });

    it("refuses a key used twice by settings and secrets", () => {
      const t = fixtureTemplate();
      t.secrets[0].key = "site-title";
      expect(problems(t).join("\n")).toMatch(/site-title.*twice/);
    });

    it.each([
      ["env", "DB_PASSWORD"],
      ["env", "SMTP_PASSWD"],
      ["env", "DB_PASS"],
      ["env", "SSH_PASSPHRASE"],
      ["env", "DB_PASSFILE"],
      ["env", "DB_PW"],
      ["env", "APP_SECRET"],
      ["env", "GITHUB_TOKEN"],
      ["env", "SIGNING_KEY"],
      ["env", "STRIPE_API_KEY"],
      ["env", "APIKEY"],
      ["env", "SIGNING_PRIVATE_KEY"],
      ["env", "DB_CREDENTIAL"],
      ["env", "DB_CRED"],
      ["key", "admin-password"],
      ["key", "admin-pass"],
      ["key", "ssh-passphrase"],
      ["key", "db-passfile"],
      ["key", "db-pw"],
      ["key", "pw-file"],
      ["key", "api-key"],
      ["key", "private-key"],
      ["key", "signing-key"],
      ["key", "client-secret"],
      ["key", "auth-token"],
      ["key", "db-credential"],
      ["key", "db-cred"],
    ])("refuses a setting whose %s %s looks like a credential", (field, value) => {
      const t = fixtureTemplate();
      t.settings[0][field] = value;
      expect(problems(t)).toEqual([
        expect.stringMatching(new RegExp(`^settings\\.0\\.${field}: .*secrets`)),
      ]);
    });

    it.each([
      ["spawn-rate", "SPAWN_RATE"],
      ["bypass-cache", "BYPASS_CACHE"],
      ["compass-dir", "COMPASS_DIR"],
      ["surpass-limit", "SURPASS_LIMIT"],
      ["trespass-mode", "TRESPASS_MODE"],
    ])("takes non-credential setting %s (%s)", (key, env) => {
      const t = fixtureTemplate();
      t.settings[0].key = key;
      t.settings[0].env = env;
      expect(problems(t)).toEqual([]);
    });

    it.each(["SSH_PUBLIC_KEY", "TURNSTILE_SITE_KEY", "PRIMARY_KEY"])(
      "fails closed on whole-word `key` setting env %s: must be declared under `secrets`",
      (env) => {
        const t = fixtureTemplate();
        t.settings[0].env = env;
        expect(problems(t)).toEqual([expect.stringMatching(/^settings\.0\.env: .*secrets/)]);
      },
    );

    it.each([
      ["host", "SMTP_HOST_SECRET"],
      ["port", "SMTP_PW"],
      ["tls", "SMTP_TLS_KEY"],
      ["from", "SMTP_FROM_TOKEN"],
    ])("refuses a credential-named non-secret smtp.env.%s (%s)", (field, env) => {
      const t = fixtureTemplate();
      t.smtp.env[field] = env;
      expect(problems(t)).toEqual([
        expect.stringMatching(new RegExp(`^smtp\\.env\\.${field}: .*looks like a credential`)),
      ]);
    });

    it.each([
      ["a line break", "My\nsite"],
      ["a tab", "My\tsite"],
      ["a NUL", "My\u0000site"],
      ["a DEL", "My\u007fsite"],
      ["4097 characters", "x".repeat(4097)],
    ])("refuses a default with %s", (_, value) => {
      const t = fixtureTemplate();
      t.settings[0].default = value;
      expect(problems(t)[0]).toMatch(/^settings\.0\.default: /);
    });

    it("takes a default of 4096 characters", () => {
      const t = fixtureTemplate();
      t.settings[0].default = "x".repeat(4096);
      expect(problems(t)).toEqual([]);
    });

    it.each([
      ["a line break", "da\nrk"],
      ["4097 characters", "x".repeat(4097)],
    ])("refuses an enum value with %s", (_, value) => {
      const t = fixtureTemplate();
      t.settings[6].values = ["light", value];
      expect(problems(t)[0]).toMatch(/^settings\.6\.values\.1: /);
    });

    it.each([
      ["url", "hostname", 5],
      ["url", "number", 2],
      ["domain", "number", 2],
      ["domain", "email", 4],
      ["url", "enum", 6],
      ["dashboard", "hostname", 5],
      ["dashboard", "number", 2],
      ["mail-domain", "email", 4],
      ["email", "string", 0],
      ["name", "email", 4],
      ["first-name", "number", 2],
      ["last-name", "number", 2],
      ["timezone", "enum", 6],
    ])("refuses fill %s on a %s setting", (fill, _, index) => {
      const t = fixtureTemplate();
      t.settings[index].fill = fill;
      expect(problems(t)).toEqual([
        expect.stringMatching(new RegExp(`^settings\\.${index}\\.fill: `)),
      ]);
    });

    it.each([
      ["url", 0],
      ["domain", 0],
      ["domain", 5],
      ["dashboard", 0],
      ["mail-domain", 5],
      ["email", 4],
      ["name", 0],
      ["first-name", 0],
      ["last-name", 0],
      ["timezone", 0],
    ])("takes fill %s on setting %i", (fill, index) => {
      const t = fixtureTemplate();
      t.settings[index].fill = fill;
      expect(problems(t)).toEqual([]);
    });

    it("takes a language only with the languages the app has, each by its web tag", () => {
      const t = fixtureTemplate();
      t.settings[0] = { ...t.settings[0], fill: "language", default: undefined };
      expect(problems(t)).toEqual([expect.stringMatching(/^settings\.0\.languages: is needed/)]);
      t.settings[0].languages = { de: "deu", "pt-BR": "por" };
      expect(problems(t)).toEqual([]);
      t.settings[0].languages = { German: "deu" };
      expect(problems(t)[0]).toMatch(/web tag/);
      t.settings[0].languages = {};
      expect(problems(t)).toEqual([expect.stringMatching(/^settings\.0\.languages: must have/)]);
      t.settings[0] = { ...t.settings[0], languages: { de: "deu", en: "eng" }, default: "eng" };
      expect(problems(t)).toEqual([]);
      t.settings[0].default = "en";
      expect(problems(t)).toEqual([expect.stringMatching(/^settings\.0\.default: must be one/)]);
      t.settings[0].default = undefined;
      t.settings[0] = { ...t.settings[0], fill: undefined, languages: { de: "deu" } };
      expect(problems(t)).toEqual([expect.stringMatching(/^settings\.0\.languages: is only/)]);
    });

    it("takes a module only for the dashboard's address", () => {
      const t = fixtureTemplate();
      t.settings[0] = { ...t.settings[0], fill: "dashboard", module: "gamesrv" };
      expect(problems(t)).toEqual([]);
      t.settings[0].fill = "url";
      expect(problems(t)).toEqual([expect.stringMatching(/^settings\.0\.module: is only/)]);
    });

    it("takes an advanced setting only when it can stay unopened: with a default, or optional", () => {
      const t = fixtureTemplate();
      t.settings[0] = { ...t.settings[0], advanced: true, required: true, default: "a" };
      expect(problems(t)).toEqual([]);
      t.settings[0].default = undefined;
      expect(problems(t)).toEqual([expect.stringMatching(/^settings\.0\.advanced: needs/)]);
      t.settings[0].required = false;
      expect(problems(t)).toEqual([]);
    });
  });

  it("takes a body limit up to the core's 2048 MB and refuses one above", () => {
    const t = fixtureTemplate();
    t.web.maxBodyMb = 2048;
    expect(problems(t)).toEqual([]);
    t.web.maxBodyMb = 2049;
    expect(problems(t)[0]).toMatch(/^web\.maxBodyMb: /);
  });

  it("takes `single` and `streaming` only as true, and `root` as the only probe rule", () => {
    const t = fixtureTemplate();
    Object.assign(t.web, { single: true, streaming: true, probeRule: "root" });
    expect(problems(t)).toEqual([]);
    Object.assign(t.web, { single: false, streaming: false, probeRule: "anywhere" });
    expect(problems(t)).toEqual([
      expect.stringMatching(/^web\.single: /),
      expect.stringMatching(/^web\.streaming: /),
      expect.stringMatching(/^web\.probeRule: /),
    ]);
  });

  it("takes what a companion's database needs, and only for companions it has", () => {
    const t = fixtureTemplate();
    t.web.healthTimeoutSeconds = 300;
    t.images.pg = { ...t.images.app };
    t.releaseCommand = "/bin/true";
    t.dependsOn = ["pg"];
    t.companions = [{ image: "pg", memoryMb: 512, shmSizeMb: 128 }];
    const pg = { path: `${t.workdir}/pg`, purpose: "Database", image: "pg", snapshot: "stopped" };
    t.storage = [pg];
    expect(problems(t)).toEqual([]);

    t.companions[0].shmSizeMb = 1024;
    t.dependsOn = ["pg", "other"];
    expect(problems(t)).toEqual([
      expect.stringMatching(/^dependsOn\.1: names `other`/),
      expect.stringMatching(/^companions\.0\.shmSizeMb: must be at most/),
    ]);
    t.companions[0].shmSizeMb = 128;
    t.dependsOn = ["pg"];
    delete t.releaseCommand;
    expect(problems(t)).toEqual([expect.stringMatching(/^dependsOn: is what the release/)]);
    delete t.dependsOn;
    t.storage = [{ path: `${t.workdir}/files`, purpose: "Files", snapshot: "stopped" }];
    expect(problems(t)).toEqual([]);
  });

  it("takes `snapshotOnPortainer` only where OpsCrew would have to stop the app and can't", () => {
    const t = fixtureTemplate();
    const files = { path: `${t.workdir}/files`, purpose: "Files", snapshot: "stopped" };
    t.storage = [{ ...files, snapshotOnPortainer: "live" }];
    t.targets = ["server", "portainer"];
    expect(problems(t)).toEqual([]);
    const refused = [expect.stringMatching(/^storage\.0\.snapshotOnPortainer: is only for/)];
    t.targets = ["server"];
    expect(problems(t)).toEqual(refused);
    t.targets = ["server", "portainer"];
    t.storage = [{ ...files, snapshot: "none", snapshotOnPortainer: "live" }];
    expect(problems(t)).toEqual(refused);
    t.storage = [{ ...files, snapshotOnPortainer: "stopped" }];
    expect(problems(t)).toEqual([expect.stringMatching(/^storage\.0\.snapshotOnPortainer: /)]);
  });

  it.each(["/install.php?step=1", "/health#ready"])(
    "refuses the health route %s: the core's health check takes a path only",
    (path) => {
      const t = fixtureTemplate();
      t.web.healthPath = path;
      expect(problems(t)).toEqual([
        expect.stringMatching(
          /^web\.healthPath: has `\?` or `#`, but the core's health check takes a path only/,
        ),
      ]);
    },
  );

  it.each([
    ["workdir", "srv/app"],
    ["workdir", "/srv/../etc"],
    ["storage.0.path", "data"],
    ["web.healthPath", "health"],
    ["web.port", 0],
    ["ports.0.protocol", "sctp"],
    ["category", "blog"],
    ["stage", "draft"],
    ["targets.0", "hosting"],
    ["mail.records.0", "spf2"],
    ["upstream.homepage", "http://example.org"],
    ["releaseCommand", "php a.php\nphp b.php"],
  ])("refuses a bad %s", (path, value) => {
    const t = fixtureTemplate();
    setAt(t, path, value);
    expect(problems(t)[0]).toMatch(new RegExp(`^${path.replaceAll(".", "\\.")}: `));
  });

  it("takes the category `dns`, for a DNS server", () => {
    expect(problems({ ...fixtureTemplate(), category: "dns" })).toEqual([]);
  });
});

describe("TemplateSchema: an agent's token as a secret", () => {
  /** The fixture with its user secret turned into an agent's token, with `module` if given. */
  // biome-ignore lint/suspicious/noExplicitAny: tests change the parsed YAML freely.
  function withAgent(module?: unknown): any {
    const t = fixtureTemplate();
    t.secrets[1].source = "agent";
    if (module !== undefined) t.secrets[1].module = module;
    return t;
  }

  it("takes `source: agent` with the module its token reaches", () => {
    expect(problems(withAgent("notes"))).toEqual([]);
  });

  it("refuses `source: agent` without a module", () => {
    expect(problems(withAgent())).toEqual([
      "secrets.1.module: names the module the agent's token reaches: `source: agent` needs it",
    ]);
  });

  it.each(["user", "generated"])("refuses a module on a `%s` secret", (source) => {
    const t = withAgent("notes");
    t.secrets[1].source = source;
    expect(problems(t)).toEqual([
      "secrets.1.module: is only for `source: agent`, whose token reaches a module",
    ]);
  });

  it.each(["n", "Notes", "1notes", "notes_app", `n${"a".repeat(31)}`, 7])(
    "refuses the module %s, which can't be a module's id",
    (module) => {
      expect(problems(withAgent(module))[0]).toMatch(/^secrets\.1\.module: /);
    },
  );
});

describe("TemplateSchema: an optional secret", () => {
  // biome-ignore lint/suspicious/noExplicitAny: tests change the parsed YAML freely.
  function withOptional(source: string, optional: unknown = true): any {
    const t = fixtureTemplate();
    t.secrets[1].source = source;
    if (source === "agent") t.secrets[1].module = "notes";
    t.secrets[1].optional = optional;
    return t;
  }

  it("takes `optional: true` on a secret the member gives", () => {
    expect(problems(withOptional("user"))).toEqual([]);
  });

  it.each(["generated", "agent"])("refuses `optional` on a `%s` secret", (source) => {
    expect(problems(withOptional(source))).toEqual([
      "secrets.1.optional: is only for `source: user`, a secret the member may leave empty",
    ]);
  });

  it.each([false, "yes", 1])("refuses `optional: %s`", (optional) => {
    expect(problems(withOptional("user", optional))[0]).toMatch(/^secrets\.1\.optional: /);
  });
});

describe("TemplateSchema: container paths", () => {
  it.each(["/", "/srv/app", "/var/www/html", "/opt/app-1.2_x"])(
    "takes the workdir %s",
    (workdir) => {
      const t = fixtureTemplate();
      t.workdir = workdir;
      t.storage[0].path = workdir === "/" ? "/data" : `${workdir}/data`;
      expect(problems(t)).toEqual([]);
    },
  );

  it.each([
    ["/srv/app/", "a trailing"],
    ["//srv/app", "an empty"],
    ["/srv//app", "an empty"],
    ["/srv/$app", "a dollar"],
    ["/srv/my app", "a space"],
    ["/srv\\app", "a backslash"],
    ["/srv/./app", "a dot"],
    ["srv/app", "relative"],
  ])("refuses the workdir %s, in a plain sentence, as the core does", (workdir) => {
    const t = fixtureTemplate();
    t.workdir = workdir;
    expect(problems(t)).toEqual([
      expect.stringMatching(/^workdir: must be an absolute path in the container such as/),
    ]);
  });

  it.each(["/srv/app/data/", "/srv/app//data", "/srv/app/$data"])(
    "refuses the storage folder %s",
    (path) => {
      const t = fixtureTemplate();
      t.storage[0].path = path;
      expect(problems(t)[0]).toMatch(/^storage.0.path: must be an absolute path/);
    },
  );
});

describe("TemplateSchema: storage inside the working folder", () => {
  // biome-ignore lint/suspicious/noExplicitAny: tests change the parsed YAML freely.
  function withStorage(workdir: string, ...paths: string[]): any {
    const t = fixtureTemplate();
    t.workdir = workdir;
    t.storage = paths.map((path) => ({ path, purpose: "Data." }));
    return t;
  }

  it.each([
    ["/srv/app", "/srv/app/data"],
    ["/srv/app", "/srv/app/data/uploads"],
    ["/", "/data"],
  ])("takes a folder inside the working folder (%s, %s)", (workdir, path) => {
    expect(problems(withStorage(workdir, path))).toEqual([]);
  });

  it.each([
    ["/srv/app", "/srv/application/data"],
    ["/srv/app", "/var/lib/app"],
    ["/srv/app", "/srv/app"],
    ["/srv/app", "/srv"],
    ["/", "/"],
  ])("refuses a folder outside the working folder (%s, %s)", (workdir, path) => {
    expect(problems(withStorage(workdir, path))).toEqual([
      expect.stringMatching(/^storage.0.path: isn.t inside the template.s `workdir`/),
    ]);
  });

  it("names every folder outside, by its index", () => {
    expect(problems(withStorage("/srv/app", "/srv/app/data", "/var/a", "/var/b"))).toEqual([
      expect.stringMatching(/^storage.1.path: /),
      expect.stringMatching(/^storage.2.path: /),
    ]);
  });
});

describe("TemplateSchema: ports, folders and companions as the core's 0.2.15 takes them", () => {
  // biome-ignore lint/suspicious/noExplicitAny: tests change the parsed YAML freely.
  function withParts(change: (t: any) => void): any {
    const t = fixtureTemplate();
    t.workdir = "/";
    t.images.sidecar = { ...t.images.app, repository: "example.org/sample/sidecar" };
    t.ports = [{ port: 2525, protocol: "tcp", purpose: "Mail.", image: "sidecar" }];
    t.storage = [
      { path: "/data", purpose: "Uploads." },
      { path: "/var/spool/side", purpose: "The sidecar's queue.", image: "sidecar" },
    ];
    t.companions = [{ image: "sidecar", memoryMb: 128, envFrom: ["API_TOKEN", "SITE_URL"] }];
    change(t);
    return t;
  }

  it("takes ports and folders of the app or a companion, and companions with the app's variables", () => {
    expect(problems(withParts(() => {}))).toEqual([]);
  });

  it("takes a port or a folder of an image that isn't a companion: generation keeps its blocker", () => {
    expect(problems(withParts((t) => delete t.companions))).toEqual([]);
  });

  it.each([
    [22, "tcp"],
    [80, "tcp"],
    [443, "tcp"],
    [443, "udp"],
  ])("refuses the core's own port %i/%s", (port, protocol) => {
    expect(problems(withParts((t) => t.ports.push({ port, protocol, purpose: "Web." })))).toEqual([
      expect.stringMatching(/^ports.1.port: .*the core's own/),
    ]);
  });

  it("takes 22/udp and 80/udp, which the core doesn't keep", () => {
    const t = withParts((t) =>
      t.ports.push(
        { port: 22, protocol: "udp", purpose: "Game." },
        { port: 80, protocol: "udp", purpose: "Game." },
      ),
    );
    expect(problems(t)).toEqual([]);
  });

  it("refuses a port and protocol listed twice, and takes the same port on both protocols", () => {
    const twice = withParts((t) =>
      t.ports.push({ port: 2525, protocol: "tcp", purpose: "Again." }),
    );
    expect(problems(twice)).toEqual([expect.stringMatching(/^ports.1.port: uses the public port/)]);
    const both = withParts((t) => t.ports.push({ port: 2525, protocol: "udp", purpose: "Also." }));
    expect(problems(both)).toEqual([]);
  });

  it("refuses a purpose over the core's length or on two lines", () => {
    const long = withParts((t) => {
      t.ports[0].purpose = "p".repeat(121);
      t.storage[0].purpose = "s".repeat(161);
    });
    expect(problems(long)).toEqual([
      expect.stringMatching(/^ports.0.purpose: /),
      expect.stringMatching(/^storage.0.purpose: /),
    ]);
    const lines = withParts((t) => {
      t.ports[0].purpose = "Mail\nsubmission.";
    });
    expect(problems(lines)).toEqual([expect.stringMatching(/^ports.0.purpose: must be a single/)]);
  });

  it("refuses more than 32 ports, 16 folders or 24 companions", () => {
    const many = withParts((t) => {
      t.ports = Array.from({ length: 33 }, (_, i) => ({
        port: 3000 + i,
        protocol: "tcp",
        purpose: "Game.",
      }));
      t.storage = Array.from({ length: 17 }, (_, i) => ({ path: `/d${i}`, purpose: "Data." }));
      t.companions = Array.from({ length: 25 }, () => ({ image: "sidecar", memoryMb: 64 }));
    });
    const found = problems(many);
    for (const field of ["ports", "storage", "companions"]) {
      expect(found).toContainEqual(expect.stringMatching(new RegExp(`^${field}: `)));
    }
  });

  it("refuses a folder inside another, or the same folder twice", () => {
    const inside = withParts((t) => t.storage.push({ path: "/data/cache", purpose: "Cache." }));
    expect(problems(inside)).toEqual([
      expect.stringMatching(/^storage.2.path: is `\/data` or nested with it/),
    ]);
  });

  it("refuses an owner the template's images lack", () => {
    const t = withParts((t) => {
      t.ports[0].image = "nope";
      t.storage[1].image = "nope";
      t.companions[0].image = "nope";
    });
    expect(problems(t)).toEqual([
      "ports.0.image: names the image `nope`, which the template's `images` lacks",
      "storage.1.image: names the image `nope`, which the template's `images` lacks",
      "companions.0.image: names the image `nope`, which the template's `images` lacks",
    ]);
  });

  it.each([
    ["app", /the app's own image/],
    ["proxy", /a name OpsCrew uses itself/],
    ["queue", /a worker's or a service's name/],
    ["mariadb", /a worker's or a service's name/],
  ])("refuses the companion image %s", (image, message) => {
    const t = withParts((t) => {
      t.images[image] ??= t.images.sidecar;
      t.companions.push({ image, memoryMb: 64 });
    });
    expect(problems(t)).toEqual([expect.stringMatching(/^companions.1.image: /)]);
    expect(problems(t)[0]).toMatch(message);
  });

  it("refuses a companion listed twice", () => {
    const t = withParts((t) => t.companions.push({ image: "sidecar", memoryMb: 64 }));
    expect(problems(t)).toEqual([
      expect.stringMatching(/^companions.1.image: uses the companion image `sidecar` twice/),
    ]);
  });

  it("refuses a companion variable the app doesn't declare, or one listed twice", () => {
    const t = withParts((t) => {
      t.companions[0].envFrom = ["NOT_DECLARED", "API_TOKEN", "API_TOKEN"];
    });
    expect(problems(t)).toEqual([
      expect.stringMatching(/^companions.0.envFrom.0: names `NOT_DECLARED`/),
      expect.stringMatching(/^companions.0.envFrom.2: uses the variable `API_TOKEN` twice/),
    ]);
  });

  it.each([
    "/etc",
    "/proc/x",
    "/sys",
    "/dev/shm",
    "/var/run/side",
    "/run/docker.sock",
    "/var/sp@ol",
    `/var/${"a".repeat(236)}`,
  ])("refuses the companion folder %s, which the core can't mount", (path) => {
    const t = withParts((t) => {
      t.storage[1].path = path;
    });
    expect(problems(t)).toEqual([
      expect.stringMatching(/^storage.1.path: can't be mounted in a companion/),
    ]);
  });

  it("takes a companion folder under /etc, as the core does", () => {
    const t = withParts((t) => {
      t.storage[1].path = "/etc/dkim";
    });
    expect(problems(t)).toEqual([]);
  });

  it("takes a companion folder of 240 characters, the core's longest", () => {
    const t = withParts((t) => {
      t.storage[1].path = `/var/${"a".repeat(235)}`;
    });
    expect(problems(t)).toEqual([]);
  });

  it("refuses a companion named as a service's container: Postgres runs as `db`", () => {
    const t = withParts((t) => {
      t.services.push({ kind: "postgres", memoryMb: 256, licence: "PostgreSQL" });
      t.images.db = t.images.sidecar;
      t.companions.push({ image: "db", memoryMb: 64 });
    });
    expect(problems(t)).toEqual([
      expect.stringMatching(/^companions.1.image: is also a worker's or a service's name/),
    ]);
    // `postgres` itself names no container then, so a companion may take it.
    const named = withParts((t) => {
      t.services = [{ kind: "postgres", memoryMb: 256, licence: "PostgreSQL" }];
      t.images.postgres = t.images.sidecar;
      t.companions.push({ image: "postgres", memoryMb: 64 });
    });
    expect(problems(named)).toEqual([]);
  });

  it("refuses the app's web port as a public port of the app, which would skip the edge", () => {
    const t = withParts((t) => t.ports.push({ port: 8080, protocol: "tcp", purpose: "Web." }));
    expect(problems(t)).toEqual([expect.stringMatching(/^ports.1.port: is the app's web port/)]);
    const owned = withParts((t) =>
      t.ports.push({ port: 8080, protocol: "tcp", purpose: "Web.", image: "app" }),
    );
    expect(problems(owned)).toEqual([
      expect.stringMatching(/^ports.1.port: is the app's web port/),
    ]);
  });

  it("takes the web port's number over UDP, or on a companion", () => {
    const t = withParts((t) =>
      t.ports.push(
        { port: 8080, protocol: "udp", purpose: "Game." },
        { port: 8080, protocol: "tcp", purpose: "Sidecar.", image: "sidecar" },
      ),
    );
    expect(problems(t)).toEqual([]);
  });

  describe("a switch that opens a port (`settings[].opens`)", () => {
    const opens = {
      port: 8005,
      protocol: "tcp",
      purpose: "The live DJ.",
      image: "sidecar",
      about: "A DJ's program can connect.",
      risk: "The password isn't encrypted on its way.",
      connect: [{ label: "User", value: "source" }],
    };
    const flag = { key: "dj", label: "Take a live DJ", type: "boolean", default: false };
    // biome-ignore lint/suspicious/noExplicitAny: tests change the parsed YAML freely.
    const withSwitch = (change: Record<string, any> = {}, port: Record<string, any> = {}) =>
      withParts((t) =>
        t.settings.push({ ...flag, required: false, opens: { ...opens, ...port }, ...change }),
      );
    const at = (t: { settings: unknown[] }) => `settings.${t.settings.length - 1}`;

    it("takes one with a variable the app reads, and one with none", () => {
      expect(problems(withSwitch())).toEqual([]);
      expect(problems(withSwitch({ env: "LIVE_DJ" }))).toEqual([]);
    });

    it("needs a variable on every other setting", () => {
      const t = withSwitch({ opens: undefined });
      expect(problems(t)).toEqual([
        `${at(t)}.env: is missing: name the variable the app reads the value from`,
      ]);
    });

    it("is off until the member turns it on: a boolean whose default is false", () => {
      for (const change of [
        { default: true },
        { default: undefined },
        { type: "string", default: "false" },
      ]) {
        const t = withSwitch({ env: "LIVE_DJ", ...change });
        expect(problems(t)).toEqual([
          `${at(t)}.opens: is only for a \`boolean\` setting with \`default: false\`: the port stays closed until the member turns it on`,
        ]);
      }
    });

    it("may open the app's own web port, which `ports` never does", () => {
      expect(problems(withSwitch({}, { port: 8080, image: undefined }))).toEqual([]);
    });

    it("refuses the core's own ports, and a port listed or opened already", () => {
      for (const [port, message] of [
        [443, /is the core's own/],
        [2525, /uses the public port `2525\/tcp` twice/],
      ] as const) {
        const t = withSwitch({}, { port });
        expect(problems(t)).toEqual([expect.stringMatching(message)]);
        expect(problems(t)[0]).toContain(`${at(t)}.opens.port: `);
      }
    });

    it("refuses an image that runs as neither the app nor a companion", () => {
      const t = withParts((t) => {
        t.images.other = t.images.app;
        t.settings.push({ ...flag, required: false, opens: { ...opens, image: "other" } });
      });
      expect(problems(t)).toEqual([
        `${at(t)}.opens.image: names \`other\`, which is neither \`app\` nor one of \`companions\``,
      ]);
    });

    it("counts toward the core's 32 ports", () => {
      const t = withSwitch();
      t.ports = Array.from({ length: 32 }, (_, i) => ({
        port: 3000 + i,
        protocol: "tcp",
        purpose: "Game.",
      }));
      expect(problems(t)).toEqual([
        "ports: has over 32 public ports with those `settings` open, the core's most",
      ]);
    });

    it("takes text of one line for what it does and what to enter", () => {
      for (const port of [
        { about: "" },
        { about: "a".repeat(161) },
        { about: "one\ntwo" },
        { risk: undefined },
        { risk: "a".repeat(401) },
        { risk: "one\ntwo" },
        { connect: [] },
        { connect: [{ label: "User", value: "one\ntwo" }] },
        { connect: Array.from({ length: 9 }, () => ({ label: "User", value: "source" })) },
      ]) {
        expect(problems(withSwitch({}, port)), JSON.stringify(port).slice(0, 60)).toHaveLength(1);
      }
    });

    it("refuses one on bare metal, whose ports its picker opens", () => {
      const t = withSwitch();
      t.runtime = "linuxgsm";
      expect(problems(t)).toContainEqual(
        `${at(t)}.opens: is only for a template that runs in containers; remove it`,
      );
    });

    it("refuses one that would open RCON to the internet", () => {
      const t = withSwitch({}, { port: 27015, image: undefined });
      t.category = "game";
      t.game = { console: "rcon", rcon: { port: 27015, passwordVar: "RCON_PASSWORD" } };
      expect(problems(t)).toEqual([
        expect.stringMatching(/^game\.rcon\.port: is also a public TCP port of the app/),
      ]);
    });
  });

  it("trims a purpose before its checks, as the core does", () => {
    const blank = withParts((t) => {
      t.ports[0].purpose = "   ";
      t.storage[0].purpose = " ";
    });
    expect(problems(blank)).toEqual([
      expect.stringMatching(/^ports.0.purpose: /),
      expect.stringMatching(/^storage.0.purpose: /),
    ]);
    const padded = TemplateSchema.parse(withParts((t) => (t.ports[0].purpose = "  Mail.  ")));
    expect(padded.ports?.[0]?.purpose).toBe("Mail.");
  });

  describe("a companion's user", () => {
    const withUser = (user: unknown) =>
      withParts((t) => {
        t.companions[0].user = user;
      });

    it.each(["999:999", "70:70", "1000:1001"])("takes a numeric user and group, %s", (user) => {
      expect(problems(withUser(user))).toEqual([]);
      expect(TemplateSchema.parse(withUser(user)).companions?.[0]?.user).toBe(user);
    });

    it("is optional: without it the companion runs as its image's own user", () => {
      expect(TemplateSchema.parse(withParts(() => {})).companions?.[0]).not.toHaveProperty("user");
    });

    it.each([
      ["root", "0:0"],
      ["root's user", "0:999"],
      ["root's group", "999:0"],
      ["root in other digits", "00:00"],
      ["a user without a group", "999"],
      ["a name", "postgres:postgres"],
      ["empty", ""],
      ["over nine digits", "1000000000:1"],
      ["followed by a line break", "999:999\n"],
      ["a number", 999],
    ])("refuses %s", (_, user) => {
      expect(problems(withUser(user))).toEqual([expect.stringMatching(/^companions\.0\.user: /)]);
    });
  });

  describe("a companion's command", () => {
    const withCommand = (command: unknown) =>
      withParts((t) => {
        t.companions[0].command = command;
      });

    it("takes the arguments its image runs with, in exec form, as they are", () => {
      const command = ["--expand-alias=yes", "--resolver=127.0.0.11:53", "a b", "$HOME", "ünï"];
      expect(problems(withCommand(command))).toEqual([]);
      expect(TemplateSchema.parse(withCommand(command)).companions?.[0]?.command).toEqual(command);
    });

    it("is optional: without it the companion runs its image's own command", () => {
      expect(TemplateSchema.parse(withParts(() => {})).companions?.[0]).not.toHaveProperty(
        "command",
      );
    });

    it("takes the core's limits: 64 arguments of 512 characters", () => {
      expect(problems(withCommand(Array.from({ length: 64 }, () => "a".repeat(512))))).toEqual([]);
    });

    it.each([
      ["empty", []],
      ["a word, not a list", "--expand-alias=yes"],
      ["over 64 arguments", Array.from({ length: 65 }, () => "--x")],
    ])("refuses a command that is %s", (_, command) => {
      expect(problems(withCommand(command))).toEqual([
        expect.stringMatching(/^companions\.0\.command: /),
      ]);
    });

    it.each([
      ["empty", ""],
      ["over 512 characters", "a".repeat(513)],
      ["a line break", "--a\n--b"],
      ["a carriage return", "--a\r"],
      ["a tab", "--a\tb"],
      ["a NUL", "--a\0"],
      ["an escape", "--a\u001b[0m"],
      ["a DEL", "--a\u007f"],
      ["a C1 control", "--a\u0085"],
      ["not text", 53],
    ])("refuses an argument that is %s", (_, argument) => {
      expect(problems(withCommand(["--expand-alias=yes", argument]))).toEqual([
        expect.stringMatching(/^companions\.0\.command\.1: /),
      ]);
    });

    it("says what an argument may hold", () => {
      expect(problems(withCommand(["--a\nb"]))).toEqual([
        expect.stringMatching(/control character/),
      ]);
    });
  });
});

describe("TemplateSchema: the health check of an app without `web`", () => {
  const withCheck = (healthCheck: unknown) => {
    const { web: _, ...t } = fixtureTemplate();
    return { ...t, targets: ["server"], healthCheck };
  };

  it("takes a command, with a start period of up to 900 seconds or without one", () => {
    expect(problems(withCheck({ command: "check --port 25565" }))).toEqual([]);
    for (const startPeriodSeconds of [0, 900]) {
      expect(problems(withCheck({ command: "check", startPeriodSeconds }))).toEqual([]);
    }
  });

  it.each([
    [{}, /^healthCheck\.command: /],
    [{ command: " " }, /^healthCheck\.command: must be one shell command/],
    [{ command: "a\nb" }, /^healthCheck\.command: must be one shell command/],
    [{ command: "a".repeat(501) }, /^healthCheck\.command: must be at most 500 characters/],
    [{ command: "a", startPeriodSeconds: 901 }, /^healthCheck\.startPeriodSeconds: /],
    [{ command: "a", startPeriodSeconds: 1.5 }, /^healthCheck\.startPeriodSeconds: /],
    [{ command: "a", kind: "process" }, /^healthCheck\.kind: /],
    [{ kind: "linuxgsm", installSeconds: 299 }, /^healthCheck\.installSeconds: /],
    [{ kind: "linuxgsm", installSeconds: 7201 }, /^healthCheck\.installSeconds: /],
    [{ kind: "linuxgsm", command: "a" }, /^healthCheck: .*command/],
    [{ command: "a", installSeconds: 1800 }, /^healthCheck: .*installSeconds/],
  ])("refuses %j", (healthCheck, why) => {
    const game = { console: "linuxgsm" };
    expect(problems({ ...withCheck(healthCheck), game })).toEqual([expect.stringMatching(why)]);
  });

  it("takes LinuxGSM's own check for a game whose console is LinuxGSM's, and no other", () => {
    for (const check of [{ kind: "linuxgsm" }, { kind: "linuxgsm", installSeconds: 7200 }]) {
      expect(problems({ ...withCheck(check), game: { console: "linuxgsm" } })).toEqual([]);
      for (const game of [undefined, { console: "attach" }]) {
        expect(problems({ ...withCheck(check), game })).toEqual([
          expect.stringMatching(/^healthCheck\.kind: is for a game on LinuxGSM's image/),
        ]);
      }
    }
    expect(problems(withCheck({ kind: "command", command: "check" }))).toEqual([]);
  });

  it("refuses it beside `web`, whose `healthPath` is the check", () => {
    expect(problems({ ...fixtureTemplate(), healthCheck: { command: "check" } })).toEqual([
      expect.stringMatching(/^healthCheck: is for an app without `web`/),
    ]);
  });

  it("refuses it for a Portainer, where the core runs no app without `web`", () => {
    const both = { ...withCheck({ command: "check" }), targets: ["server", "portainer"] };
    expect(problems(both)).toEqual([
      expect.stringMatching(/^healthCheck: is for an app on a server.*remove `portainer`/),
    ]);
    expect(problems({ ...both, healthCheck: undefined })).toEqual([]);
  });

  it.each([
    ["linuxgsm", /^healthCheck: bare-metal LinuxGSM runs no container/],
    ["mailcow", /^healthCheck: mailcow's containers have their own checks/],
  ])("refuses it with `runtime: %s`", (runtime, why) => {
    expect(problems({ ...withCheck({ command: "check" }), runtime })).toContainEqual(
      expect.stringMatching(why),
    );
  });
});

describe("TemplateSchema: the app's added capabilities (`app.capAdd`, the core's 0.2.15)", () => {
  const withCaps = (capAdd: unknown) => ({ ...fixtureTemplate(), app: { capAdd } });

  it("takes 1 to 8 capabilities from the core's allowlist, each once", () => {
    expect(problems(withCaps(["SETUID", "SETGID"]))).toEqual([]);
    expect(problems(withCaps([...CAP_ADD_ALLOWLIST]))).toEqual([]);
  });

  it("has the core's allowlist, in its order", () => {
    expect(CAP_ADD_ALLOWLIST).toEqual([
      "CHOWN",
      "SETUID",
      "SETGID",
      "DAC_OVERRIDE",
      "NET_BIND_SERVICE",
      "FOWNER",
      "FSETID",
      "KILL",
    ]);
  });

  it.each(["SYS_ADMIN", "NET_ADMIN", "ALL", "setuid", "CAP_SETUID"])(
    "refuses %s, which the allowlist lacks",
    (cap) => {
      expect(problems(withCaps(["CHOWN", cap]))).toEqual([
        expect.stringMatching(/^app\.capAdd\.1: /),
      ]);
    },
  );

  it("refuses an empty list: leave `app` out instead", () => {
    expect(problems(withCaps([]))).toEqual([
      "app.capAdd: must list at least one capability, or omit capAdd",
    ]);
  });

  it("refuses a capability listed twice, naming it", () => {
    expect(problems(withCaps(["SETUID", "SETGID", "SETUID"]))).toEqual([
      'app.capAdd.2: duplicate capability "SETUID"; list each capability once',
    ]);
  });

  it("refuses more than 8", () => {
    expect(problems(withCaps([...CAP_ADD_ALLOWLIST, "CHOWN"]))[0]).toMatch(/^app\.capAdd: /);
  });

  it("refuses an `app` block without capabilities, or with a field it doesn't know", () => {
    expect(problems({ ...fixtureTemplate(), app: {} })[0]).toMatch(/^app\.capAdd: /);
    expect(problems({ ...fixtureTemplate(), app: { capAdd: ["KILL"], memoryMb: 512 } })).toEqual([
      expect.stringMatching(/^app: .*memoryMb/),
    ]);
  });

  // The core leaves `app.capAdd` out on serverless, hosting and managed-cloud targets; the catalog
  // has none of them, and `CAP_ADD_KEPT_ON`'s type makes a new target say whether it keeps it.
  it("is kept on both of the catalog's targets, as the core keeps it on a server and Portainer", () => {
    expect(CAP_ADD_KEPT_ON).toEqual({ server: true, portainer: true });
    for (const targets of [["server"], ["portainer"], ["server", "portainer"]]) {
      expect(problems({ ...withCaps(["SETUID"]), targets })).toEqual([]);
    }
  });
});

describe("TemplateSchema: a game's console and RCON (`game`, the core's 0.2.15)", () => {
  const validRcon = { port: 25575, passwordVar: "RCON_PASSWORD" };

  it("takes `linuxgsm`, `attach`, or `rcon` with port and passwordVar", () => {
    for (const game of [
      { console: "linuxgsm" },
      { console: "attach" },
      { console: "rcon", rcon: validRcon },
      { console: "linuxgsm", rcon: { ...validRcon, commands: true } },
      { console: "linuxgsm", rcon: { ...validRcon, commands: true, zeroId: true } },
    ]) {
      expect(problems({ ...fixtureTemplate(), game })).toEqual([]);
    }
  });

  it("refuses `game: {}`, which omits the required `console`", () => {
    expect(problems({ ...fixtureTemplate(), game: {} })).toEqual([
      expect.stringMatching(/^game\.console: /),
    ]);
  });

  it("refuses another console, or a key the core's `game` lacks", () => {
    expect(problems({ ...fixtureTemplate(), game: { console: "stdin" } })).toEqual([
      expect.stringMatching(/^game\.console: /),
    ]);
    expect(problems({ ...fixtureTemplate(), game: { console: "attach", tmux: true } })).toEqual([
      expect.stringMatching(/^game: .*tmux/),
    ]);
  });

  it("requires `rcon` when `console` is `rcon`", () => {
    expect(problems({ ...fixtureTemplate(), game: { console: "rcon" } })).toEqual([
      expect.stringMatching(/^game\.rcon: is required with `console: rcon`/),
    ]);
  });

  it.each([
    ["attach", validRcon, /^game\.rcon: is only for `console: rcon`/],
    ["attach", { ...validRcon, commands: true }, /^game\.rcon: is only for `console: rcon`/],
    ["linuxgsm", validRcon, /^game\.rcon: needs `commands: true` with `console: linuxgsm`/],
    ["rcon", { ...validRcon, commands: true }, /^game\.rcon\.commands: is only for/],
    ["linuxgsm", { ...validRcon, commands: false }, /^game\.rcon\.commands: /],
    [
      "linuxgsm",
      { ...validRcon, commands: true, dialect: "minecraft-java" },
      /^game\.rcon\.dialect: is only for `console: rcon`/,
    ],
    ["rcon", { ...validRcon, protocol: "telnet" }, /^game\.rcon\.protocol: is only for/],
    ["linuxgsm", { ...validRcon, commands: true, protocol: "quake" }, /^game\.rcon\.protocol: /],
    ["linuxgsm", { ...validRcon, commands: true, zeroId: false }, /^game\.rcon\.zeroId: /],
    [
      "linuxgsm",
      { ...validRcon, commands: true, zeroId: true, protocol: "webrcon" },
      /^game\.rcon\.zeroId: is only for Source RCON/,
    ],
    [
      "rcon",
      { ...validRcon, zeroId: true },
      /^game\.rcon\.zeroId: is only for `console: linuxgsm`/,
    ],
    [
      "rcon",
      { ...validRcon, zeroId: true, dialect: "minecraft-java" },
      /^game\.rcon\.zeroId: can't be set with `dialect: minecraft-java`/,
    ],
  ])("refuses `console: %s` with `rcon` %j", (console, rcon, message) => {
    expect(problems({ ...fixtureTemplate(), game: { console, rcon } })).toEqual([
      expect.stringMatching(message),
    ]);
  });

  it("checks the port and the variable of commands over RCON as RCON's own", () => {
    const t = fixtureTemplate();
    t.ports = [{ port: 25575, protocol: "tcp", purpose: "RCON." }];
    const rcon = { port: 25575, passwordVar: t.settings[0].env, commands: true };
    expect(problems({ ...t, game: { console: "linuxgsm", rcon } })).toEqual([
      expect.stringMatching(/^game\.rcon\.passwordVar: is declared in/),
      expect.stringMatching(/^game\.rcon\.port: is also a public TCP port/),
    ]);
  });

  it("takes a generated secret as the password of commands, but not for FiveM", () => {
    const t = fixtureTemplate();
    const secret = { ...t.secrets[0], source: "generated" };
    const found = (own: object, more: object = {}) =>
      problems({
        ...t,
        secrets: [own, ...t.secrets.slice(1)],
        game: {
          console: "linuxgsm",
          rcon: { port: 25575, passwordVar: secret.env, commands: true, ...more },
        },
      });
    const declared = [expect.stringMatching(/^game\.rcon\.passwordVar: is declared in/)];
    expect(found(secret)).toEqual([]);
    expect(found(secret, { protocol: "webrcon" })).toEqual([]);
    expect(found(secret, { protocol: "fivem" })).toEqual(declared);
    expect(found({ ...secret, source: "user" })).toEqual(declared);
  });

  it("takes the players' port for FiveM's console alone", () => {
    const t = fixtureTemplate();
    t.ports = [
      { port: 30120, protocol: "tcp", purpose: "Game information." },
      { port: 30120, protocol: "udp", purpose: "Game traffic." },
    ];
    const found = (protocol: string) =>
      problems({
        ...t,
        game: {
          console: "linuxgsm",
          rcon: { port: 30120, passwordVar: "RCON_PASSWORD", commands: true, protocol },
        },
      });
    expect(found("fivem")).toEqual([]);
    for (const other of ["webrcon", "telnet"]) {
      expect(found(other)).toEqual([
        expect.stringMatching(/^game\.rcon\.port: is also a public TCP port/),
      ]);
    }
  });

  it("gives no control RCON for commands over it", () => {
    const rcon = { ...validRcon, commands: true } as const;
    expect(gameControlContextFor({ game: { console: "linuxgsm", rcon } })).toEqual({
      runtime: "docker",
      console: "linuxgsm",
      hasRcon: false,
    });
  });

  it.each([0, 65536, 25575.5, -1, "25575"])(
    "refuses an `rcon.port` outside 1–65535 or non-integer (%j)",
    (port) => {
      expect(
        problems({
          ...fixtureTemplate(),
          game: { console: "rcon", rcon: { port, passwordVar: "RCON_PASSWORD" } },
        }),
      ).toEqual([expect.stringMatching(/^game\.rcon\.port: /)]);
    },
  );

  it.each(["RCON-PASSWORD", "1PASS", "", "RCON PASSWORD", "rcon.pass"])(
    "refuses an invalid `rcon.passwordVar` (%j)",
    (passwordVar) => {
      expect(
        problems({
          ...fixtureTemplate(),
          game: { console: "rcon", rcon: { port: 25575, passwordVar } },
        }),
      ).toEqual([expect.stringMatching(/^game\.rcon\.passwordVar: /)]);
    },
  );

  it("refuses an unknown key on `rcon`", () => {
    expect(
      problems({
        ...fixtureTemplate(),
        game: { console: "rcon", rcon: { ...validRcon, host: "127.0.0.1" } },
      }),
    ).toEqual([expect.stringMatching(/^game\.rcon: .*host/)]);
  });

  it("refuses `rcon.passwordVar` when declared in `settings`, `secrets` or `smtp`", () => {
    const tSetting = fixtureTemplate();
    expect(
      problems({
        ...tSetting,
        game: { console: "rcon", rcon: { port: 25575, passwordVar: tSetting.settings[0].env } },
      }),
    ).toEqual([expect.stringMatching(/^game\.rcon\.passwordVar: is declared in/)]);

    const tSecret = fixtureTemplate();
    expect(
      problems({
        ...tSecret,
        game: { console: "rcon", rcon: { port: 25575, passwordVar: tSecret.secrets[0].env } },
      }),
    ).toEqual([expect.stringMatching(/^game\.rcon\.passwordVar: is declared in/)]);

    const tSmtp = fixtureTemplate();
    expect(
      problems({
        ...tSmtp,
        game: { console: "rcon", rcon: { port: 25575, passwordVar: tSmtp.smtp.env.host } },
      }),
    ).toEqual([expect.stringMatching(/^game\.rcon\.passwordVar: is declared in/)]);
  });

  it("refuses `rcon.port` when listed as an app TCP public port in `ports`", () => {
    const t = fixtureTemplate();
    t.ports = [{ port: 25575, protocol: "tcp", purpose: "RCON." }];
    expect(problems({ ...t, game: { console: "rcon", rcon: validRcon } })).toEqual([
      expect.stringMatching(/^game\.rcon\.port: is also a public TCP port/),
    ]);
  });

  it("allows `rcon.port` when `ports` uses that number over UDP or on a companion", () => {
    const t = fixtureTemplate();
    t.images.sidecar = { ...t.images.app };
    t.companions = [{ image: "sidecar", memoryMb: 64 }];
    t.ports = [
      { port: 25575, protocol: "udp", purpose: "Game traffic." },
      { port: 25575, protocol: "tcp", purpose: "Sidecar.", image: "sidecar" },
    ];
    expect(problems({ ...t, game: { console: "rcon", rcon: validRcon } })).toEqual([]);
  });
});

describe("relativeToWorkdir", () => {
  it.each([
    ["/srv/app", "/srv/app/data", "data"],
    ["/srv/app", "/srv/app/a/b", "a/b"],
    ["/", "/data", "data"],
    ["/srv/app", "/srv/app", undefined],
    ["/srv/app", "/srv/application", undefined],
    ["/", "/", undefined],
  ])("gives %s and %s as %s", (workdir, path, relative) => {
    expect(relativeToWorkdir(workdir, path)).toBe(relative);
  });
});

/** Sets the value at a dotted path such as `settings.0.env`. */
function setAt(target: Record<string, never>, path: string, value: unknown): void {
  const keys = path.split(".");
  const last = keys.pop() as string;
  // biome-ignore lint/suspicious/noExplicitAny: walks parsed YAML.
  let node: any = target;
  for (const key of keys) node = node[key];
  node[last] = value;
}
