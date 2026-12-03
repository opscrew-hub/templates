import { describe, expect, it } from "vitest";
import { fixtureTemplate } from "./__fixtures__/catalog";
import { relativeToWorkdir, SHARED_ACTIONS, TemplateSchema } from "./template";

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

    it.each(["valkey", "redis", "dragonfly"])(
      "refuses the service kind %s until templates can give the core its options",
      (kind) => {
        const t = fixtureTemplate();
        t.services[0].kind = kind;
        expect(problems(t)[0]).toMatch(/^services.0.kind: /);
      },
    );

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
      ["env", "APP_SECRET"],
      ["env", "GITHUB_TOKEN"],
      ["env", "STRIPE_API_KEY"],
      ["env", "APIKEY"],
      ["env", "SIGNING_PRIVATE_KEY"],
      ["key", "admin-password"],
      ["key", "api-key"],
      ["key", "private-key"],
      ["key", "client-secret"],
    ])("refuses a setting whose %s %s looks like a credential", (field, value) => {
      const t = fixtureTemplate();
      t.settings[0][field] = value;
      expect(problems(t)).toEqual([
        expect.stringMatching(new RegExp(`^settings\\.0\\.${field}: .*secrets`)),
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
    ])("takes fill %s on setting %i", (fill, index) => {
      const t = fixtureTemplate();
      t.settings[index].fill = fill;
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
