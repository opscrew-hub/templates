import { beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { bytes, fixtureTemplate, fixtureTree } from "./__fixtures__/catalog";
import { FAKE_SECRET_KINDS, fakeSecret } from "./__fixtures__/fake-secrets";
import { type CatalogProblem, validateCatalog } from "./validate";

const T = "templates/sample-app";
/** A password written out, assembled at runtime. */
const literal = ["hunter", "2x-FAKE"].join("");
let fixture: Map<string, Uint8Array>;

beforeAll(async () => {
  fixture = await fixtureTree();
});

/** A copy of the fixture tree with `changes` applied: text sets a file, `undefined` removes it. */
function tree(changes: Record<string, string | Uint8Array | undefined> = {}) {
  const files = new Map(fixture);
  for (const [path, content] of Object.entries(changes)) {
    if (content === undefined) files.delete(path);
    else files.set(path, typeof content === "string" ? bytes(content) : content);
  }
  return files;
}

function problems(files: Map<string, Uint8Array>): CatalogProblem[] {
  const result = validateCatalog(files);
  return result.ok ? [] : result.problems;
}

/** The fixture's template.yaml after `change`. */
// biome-ignore lint/suspicious/noExplicitAny: tests change the parsed YAML freely.
function templateYaml(change: (template: any) => void): string {
  const template = fixtureTemplate();
  change(template);
  return stringify(template);
}

describe("validateCatalog", () => {
  it("returns the fixture's template with its starter files and sample inputs", () => {
    const result = validateCatalog(fixture);
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.templates).toHaveLength(1);
    const [entry] = result.templates;
    expect(entry?.template.id).toBe("sample-app");
    expect(Object.keys(entry?.files ?? {})).toEqual(["Dockerfile", "config.php"]);
    expect(entry?.files.Dockerfile).toMatch(/^FROM \{\{image:builder\}\} AS build\n/);
    expect(entry?.sampleInputs.settings.theme).toBe("dark");
  });

  it("ignores files outside catalog.yaml and templates/", () => {
    expect(
      problems(tree({ "README.md": "x".repeat(300 * 1024), "schema/src/a.ts": "{{" })),
    ).toEqual([]);
  });

  describe("catalog.yaml", () => {
    it("refuses a tree without it", () => {
      expect(problems(tree({ "catalog.yaml": undefined }))).toEqual([
        { path: "catalog.yaml", message: expect.stringMatching(/missing/) },
      ]);
    });

    it("refuses another schema version, naming both", () => {
      expect(problems(tree({ "catalog.yaml": "schemaVersion: 2\n" }))).toEqual([
        { path: "catalog.yaml", message: expect.stringMatching(/version 2.*version 1/) },
      ]);
    });

    it.each([
      ["a field it doesn't know", "schemaVersion: 1\nname: x\n"],
      ["no version", "{}\n"],
      ["YAML that doesn't parse", "schemaVersion: [1\n"],
    ])("refuses %s", (_, text) => {
      expect(problems(tree({ "catalog.yaml": text }))).toEqual([
        { path: "catalog.yaml", message: expect.any(String) },
      ]);
    });
  });

  describe("template folders", () => {
    it("refuses a folder not named after its template's id", () => {
      const files = tree();
      for (const [path, content] of fixture) {
        if (path.startsWith(`${T}/`)) {
          files.delete(path);
          files.set(path.replace(T, "templates/other-name"), content);
        }
      }
      expect(problems(files)).toEqual([
        {
          path: "templates/other-name/template.yaml",
          message: expect.stringMatching(/sample-app.*other-name/),
        },
      ]);
    });

    it("refuses two templates with one id", () => {
      const files = tree();
      for (const [path, content] of fixture) {
        if (path.startsWith(`${T}/`)) files.set(path.replace(T, "templates/zz-copy"), content);
      }
      const found = problems(files);
      expect(found).toContainEqual({
        path: "templates/zz-copy/template.yaml",
        message: expect.stringMatching(/sample-app.*templates\/sample-app\/template\.yaml/),
      });
    });

    it("refuses a folder without template.yaml", () => {
      expect(problems(tree({ [`${T}/template.yaml`]: undefined }))).toEqual([
        { path: T, message: expect.stringMatching(/template\.yaml/) },
      ]);
    });

    it("refuses a folder without sample-inputs.yaml", () => {
      expect(problems(tree({ [`${T}/sample-inputs.yaml`]: undefined }))).toEqual([
        { path: T, message: expect.stringMatching(/sample-inputs\.yaml/) },
      ]);
    });
  });

  describe("limits", () => {
    it("refuses a file over 256 KB and takes one of 256 KB", () => {
      const files = tree({
        [`${T}/files/big.txt`]: "x".repeat(256 * 1024 + 1),
        [`${T}/files/fits.txt`]: "x".repeat(256 * 1024),
      });
      expect(problems(files)).toEqual([
        { path: `${T}/files/big.txt`, message: expect.stringMatching(/256 KB/) },
      ]);
    });

    it("refuses a template of more than 50 files and takes one of 50", () => {
      const changes = (count: number) =>
        Object.fromEntries(
          Array.from({ length: count - fixtureFiles() }, (_, i) => [`${T}/files/f${i}.txt`, "x"]),
        );
      expect(problems(tree(changes(50)))).toEqual([]);
      expect(problems(tree(changes(51)))).toEqual([
        { path: T, message: expect.stringMatching(/51 files.*50/) },
      ]);
    });

    it("refuses a template.yaml over 64 KB", () => {
      const yaml = templateYaml((t) => {
        t.summary = "x".repeat(64 * 1024);
      });
      expect(problems(tree({ [`${T}/template.yaml`]: yaml }))).toEqual([
        { path: `${T}/template.yaml`, message: expect.stringMatching(/64 KB/) },
      ]);
    });

    it("refuses a file that isn't UTF-8 text", () => {
      const files = tree({ [`${T}/files/logo.png`]: new Uint8Array([0x89, 0x50, 0xff, 0xfe]) });
      expect(problems(files)).toEqual([
        { path: `${T}/files/logo.png`, message: expect.stringMatching(/UTF-8/) },
      ]);
    });
  });

  describe("starter files", () => {
    /** The fixture with `text` as its root Dockerfile, its last stage in the template's workdir. */
    const dockerfile = (text: string) =>
      tree({ [`${T}/files/Dockerfile`]: `${text}\nWORKDIR /srv/app\n` });

    describe("the root Dockerfile's working folder, which the core reads `storage` relative to", () => {
      const root = (text: string) => tree({ [`${T}/files/Dockerfile`]: text });

      it.each([
        ["the workdir", "FROM {{image:app}}\nWORKDIR /srv/app"],
        [
          "a relative WORKDIR resolved in the stage",
          "FROM {{image:app}}\nWORKDIR /srv\nWORKDIR app",
        ],
        ["a trailing slash and a quoted path", 'FROM {{image:app}}\nWORKDIR "/srv/app/"'],
        [
          "the last stage's own WORKDIR, not an earlier stage's",
          "FROM {{image:builder}} AS build\nWORKDIR /build\nFROM {{image:app}}\nWORKDIR /srv/app",
        ],
      ])("takes %s", (_, text) => {
        expect(problems(root(text))).toEqual([]);
      });

      it.each([
        ["no WORKDIR", "FROM {{image:app}}", /sets no `WORKDIR` the core can read/],
        [
          "a WORKDIR in an earlier stage only",
          "FROM {{image:builder}} AS build\nWORKDIR /srv/app\nFROM {{image:app}}",
          /sets no `WORKDIR`/,
        ],
        ["a variable", "FROM {{image:app}}\nENV D=/srv/app\nWORKDIR $D", /sets no `WORKDIR`/],
        ["another folder", "FROM {{image:app}}\nWORKDIR /srv", /`WORKDIR` is `\/srv`/],
      ])("refuses %s, naming the WORKDIR to add", (_, text, message) => {
        expect(problems(root(text))).toEqual([
          {
            path: `${T}/files/Dockerfile`,
            message: expect.stringMatching(message),
          },
        ]);
        expect(problems(root(text))[0]?.message).toMatch(/add `WORKDIR \/srv\/app`/);
      });

      it("leaves a template without storage to its image's own working folder", () => {
        const files = tree({
          [`${T}/template.yaml`]: templateYaml((t) => {
            delete t.storage;
          }),
          [`${T}/files/Dockerfile`]: "FROM {{image:app}}",
        });
        expect(problems(files)).toEqual([]);
      });

      it("takes a template without its own Dockerfile: generation's sets the workdir", () => {
        expect(problems(tree({ [`${T}/files/Dockerfile`]: undefined }))).toEqual([]);
      });
    });

    it("refuses a starter file at opscrew/declared.yaml, which generation writes", () => {
      expect(
        problems(tree({ [`${T}/files/opscrew/declared.yaml`]: "schemaVersion: 1\n" })),
      ).toEqual([
        {
          path: `${T}/files/opscrew/declared.yaml`,
          message: expect.stringMatching(/^is written by generation/),
        },
      ]);
    });

    it.each([
      ["a tag", "FROM nginx:1.27"],
      ["a digest written out", `FROM nginx@sha256:${"0123456789abcdef".repeat(4)}`],
      ["a build argument", ["ARG BASE\nFROM $", "{BASE}"].join("")],
      ["the placeholder with a tag", "FROM {{image:app}}:latest"],
      ["a platform flag and a tag", "FROM --platform=linux/amd64 nginx"],
      ["lower case", "from nginx"],
    ])("refuses a FROM line with %s", (_, text) => {
      expect(problems(dockerfile(text))).toContainEqual({
        path: `${T}/files/Dockerfile`,
        message: expect.stringMatching(/FROM.*\{\{image:<name>\}\}/),
      });
    });

    it.each([
      ["the placeholder", "FROM {{image:app}}"],
      ["a platform flag", "FROM --platform=linux/amd64 {{image:app}}"],
      ["an earlier stage", "FROM {{image:builder}} AS build\nFROM build"],
      [
        "a copy from an earlier stage",
        "FROM {{image:builder}} AS build\nFROM {{image:app}}\nCOPY --from=build /a /b",
      ],
      [
        "a copy from a stage's index",
        "FROM {{image:builder}}\nFROM {{image:app}}\nCOPY --from=0 /a /b",
      ],
      [
        "a copy from an image placeholder",
        "FROM {{image:app}}\nCOPY --from={{image:builder}} /a /b",
      ],
    ])("takes a Dockerfile with %s", (_, text) => {
      expect(problems(dockerfile(text))).toEqual([]);
    });

    it("refuses a Dockerfile copying from an image that isn't pinned", () => {
      expect(problems(dockerfile("FROM {{image:app}}\nCOPY --from=nginx:latest /a /b"))).toEqual([
        { path: `${T}/files/Dockerfile`, message: expect.stringMatching(/^line 2: .*--from/) },
      ]);
    });

    it("refuses a Dockerfile mounting an image that isn't pinned", () => {
      const text = "FROM {{image:app}}\nRUN --mount=type=bind,from=nginx,target=/n ls /n";
      expect(problems(dockerfile(text))).toEqual([
        { path: `${T}/files/Dockerfile`, message: expect.stringMatching(/^line 2: .*from=/) },
      ]);
    });

    it("checks FROM lines in every Dockerfile, under any folder", () => {
      const files = tree({ [`${T}/files/worker/Dockerfile.worker`]: "FROM alpine" });
      expect(problems(files)).toEqual([
        { path: `${T}/files/worker/Dockerfile.worker`, message: expect.stringMatching(/FROM/) },
      ]);
    });

    it("leaves FROM alone in files that aren't Dockerfiles", () => {
      const files = tree({ [`${T}/files/init.sql`]: "SELECT 1\nFROM dual;\n" });
      expect(problems(files)).toEqual([]);
    });

    it("refuses a placeholder naming an image the template lacks", () => {
      expect(problems(dockerfile("FROM {{image:app}}\nCOPY --from={{image:cache}} /a /b"))).toEqual(
        [
          {
            path: `${T}/files/Dockerfile`,
            message: expect.stringMatching(/^line 2: .*`cache`.*images/),
          },
        ],
      );
    });

    it.each([
      ["a Go template", "title: {{ .Title }}"],
      ["a misspelt placeholder", "image: {{img:app}}"],
      ["an unclosed placeholder", "image: {{image:app"],
    ])("refuses any other {{ in a starter file: %s", (_, text) => {
      expect(problems(tree({ [`${T}/files/config.yaml`]: `a: 1\n${text}\n` }))).toEqual([
        { path: `${T}/files/config.yaml`, message: expect.stringMatching(/^line 2: .*\{\{/) },
      ]);
    });

    it("takes {{ in a template folder's other files, such as its test", () => {
      expect(problems(tree({ [`${T}/template.test.ts`]: 'const x = "{{ y }}";\n' }))).toEqual([]);
    });

    it.each([
      ["a line continuation", "FROM {{image:app}}\nCOPY \\\n  --from=nginx:latest /a /b"],
      [
        "a mount on a continued line",
        "FROM {{image:app}}\nRUN \\\n  --mount=type=bind,from=alpine,target=/x true",
      ],
      [
        "an upper-case mount key",
        "FROM {{image:app}}\nRUN --mount=type=bind,FROM=alpine,target=/x true",
      ],
      [
        "a quoted mount field",
        'FROM {{image:app}}\nRUN --mount=type=bind,"from=alpine",target=/x true',
      ],
      ["a quoted --from", 'FROM {{image:app}}\nCOPY --from="alpine" /a /b'],
      ["ONBUILD", "FROM {{image:app}}\nONBUILD COPY --from=alpine /a /b"],
      [
        "a comment inside a continuation",
        "FROM {{image:app}}\nCOPY \\\n# note\n  --from=alpine /a /b",
      ],
      ["a continued FROM", "FROM \\\n  alpine"],
    ])("refuses an image that isn't pinned behind %s", (_, text) => {
      expect(problems(dockerfile(text))).toEqual([
        { path: `${T}/files/Dockerfile`, message: expect.stringMatching(/\{\{image:<name>\}\}/) },
      ]);
    });

    it.each([
      [
        "a continued copy from an earlier stage",
        "FROM {{image:builder}} AS build\nFROM {{image:app}}\nCOPY \\\n  --from=build /a /b",
      ],
      [
        "a mount without from=",
        "FROM {{image:app}}\nRUN --mount=type=cache,target=/root/.cache true",
      ],
      [
        "a syntax directive naming an image placeholder",
        "# syntax={{image:builder}}\nFROM {{image:app}}",
      ],
    ])("takes a Dockerfile with %s", (_, text) => {
      expect(problems(dockerfile(text))).toEqual([]);
    });

    it.each([
      ["#escape=`", "#escape=`\nFROM {{image:app}}"],
      ["# escape=\\", "# escape=\\\nFROM {{image:app}}"],
      [
        "# ESCAPE = ` with a backtick continuation",
        "# ESCAPE = `\nFROM {{image:app}}\nCOPY `\n  --from=alpine /a /b",
      ],
    ])("refuses the escape directive: %s", (_, text) => {
      expect(problems(dockerfile(text))).toContainEqual({
        path: `${T}/files/Dockerfile`,
        message: expect.stringMatching(/^line 1: .*escape/),
      });
    });

    it("refuses a syntax directive naming an image that isn't pinned", () => {
      expect(problems(dockerfile("# syntax=docker/dockerfile:1\nFROM {{image:app}}"))).toEqual([
        { path: `${T}/files/Dockerfile`, message: expect.stringMatching(/^line 1: .*syntax/) },
      ]);
    });

    it.each(["dockerfile", "Dockerfile-prod", "app.dockerfile", "DOCKERFILE.dev", "Containerfile"])(
      "checks %s as a Dockerfile",
      (name) => {
        expect(problems(tree({ [`${T}/files/${name}`]: "FROM alpine" }))).toEqual([
          { path: `${T}/files/${name}`, message: expect.stringMatching(/FROM/) },
        ]);
      },
    );
  });

  describe("paths", () => {
    it.each([
      ["a climb out of the folder", "files/../../.github/workflows/x.yml"],
      ["backslashes", "files/..\\..\\x.sh"],
      ["an empty part", "files//etc/passwd"],
      ["a drive letter", "files/C:/x"],
      ["a right-to-left override", "files/a\u202Egnp.sh"],
      ["a space", "files/my file.txt"],
      ["a lone dot", "files/./x"],
    ])("refuses a path with %s", (_, name) => {
      const found = problems(tree({ [`${T}/${name}`]: "x" }));
      expect(found).toEqual([
        { path: expect.stringMatching(/^templates\/sample-app\//), message: expect.any(String) },
      ]);
      expect(found[0]?.path).toMatch(/^[\x20-\x7e]+$/);
    });

    it("refuses a folder name with characters outside the plain set", () => {
      expect(problems(tree({ "templates/bad name/template.yaml": "x" }))).toEqual([
        { path: "templates/bad name/template.yaml", message: expect.any(String) },
      ]);
    });

    it("keeps a starter file named __proto__ as an ordinary file", () => {
      const result = validateCatalog(tree({ [`${T}/files/__proto__`]: "kept\n" }));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const files = result.templates[0]?.files ?? {};
      expect(Object.hasOwn(files, "__proto__")).toBe(true);
      expect(Object.getOwnPropertyDescriptor(files, "__proto__")?.value).toBe("kept\n");
      expect(Object.keys(files)).toEqual(["Dockerfile", "__proto__", "config.php"]);
    });
  });

  describe("secrets", () => {
    it.each(FAKE_SECRET_KINDS)("refuses a %s in a starter file, never repeating it", (kind) => {
      const secret = fakeSecret(kind);
      const found = problems(tree({ [`${T}/files/.env`]: `# settings\n${secret}\n` }));
      expect(found).toEqual([
        { path: `${T}/files/.env`, message: expect.stringMatching(/^line 2 looks like/) },
      ]);
      expect(JSON.stringify(found)).not.toContain(secret.slice(4, 20));
    });

    it("refuses a secret in a template's field, naming the field", () => {
      const secret = fakeSecret("github-token");
      const yaml = templateYaml((t) => {
        t.settings[0].default = secret;
      });
      const found = problems(tree({ [`${T}/template.yaml`]: yaml }));
      expect(found).toContainEqual({
        path: `${T}/template.yaml`,
        message: expect.stringMatching(/^settings\[0\]\.default looks like a GitHub token/),
      });
      expect(JSON.stringify(found)).not.toContain(secret.slice(4, 20));
    });

    it("refuses a secret written with YAML escapes, which only the parsed field shows", () => {
      const secret = fakeSecret("github-token");
      const escaped = `\\x${secret.charCodeAt(0).toString(16)}${secret.slice(1)}`;
      const yaml = stringify(fixtureTemplate()).replace(
        "summary: A fake web app the schema's tests use.",
        `summary: "${escaped}"`,
      );
      expect(problems(tree({ [`${T}/template.yaml`]: yaml }))).toEqual([
        { path: `${T}/template.yaml`, message: expect.stringMatching(/^summary looks like/) },
      ]);
    });

    it("refuses a secret in an extension's block", () => {
      const yaml = templateYaml((t) => {
        t.extensions.notes.token = fakeSecret("slack-token");
      });
      expect(problems(tree({ [`${T}/template.yaml`]: yaml }))).toContainEqual({
        path: `${T}/template.yaml`,
        message: expect.stringMatching(/^extensions\.notes\.token looks like a Slack token/),
      });
    });

    it.each([
      ["on the next line", (key: string) => `${key}:\n          ${literal}`],
      ["in a block scalar", (key: string) => `${key}: |\n          ${literal}`],
      ["on the key's line", (key: string) => `${key}: ${literal}`],
    ])("refuses a password written out in a field, %s", (_, value) => {
      const yaml = stringify(fixtureTemplate()).replace(
        "    pinned: true",
        `    pinned: true\n    db:\n      ${value(["pass", "word"].join(""))}`,
      );
      const found = problems(tree({ [`${T}/template.yaml`]: yaml }));
      expect(found).toContainEqual({
        path: `${T}/template.yaml`,
        message: expect.stringMatching(/^extensions\.notes\.db\.password looks like a credential/),
      });
      expect(JSON.stringify(found)).not.toContain(literal);
    });

    it("names the parent field for a secret-shaped key, never the key", () => {
      const secret = fakeSecret("github-token");
      const yaml = templateYaml((t) => {
        t.extensions.notes[secret] = 1;
      });
      const found = problems(tree({ [`${T}/template.yaml`]: yaml }));
      expect(found).toContainEqual({
        path: `${T}/template.yaml`,
        message: expect.stringMatching(/^a key under extensions\.notes looks like a GitHub token/),
      });
      expect(JSON.stringify(found)).not.toContain(secret.slice(4, 20));
    });

    it.each([
      [
        "an unknown top-level key",
        "template.yaml",
        (secret: string) =>
          templateYaml((t) => {
            t[secret] = 1;
          }),
      ],
      [
        "a variable used twice",
        "template.yaml",
        (secret: string) =>
          templateYaml((t) => {
            t.settings[1].env = secret;
            t.settings[2].env = secret;
          }),
      ],
      [
        "a sample input's key",
        "sample-inputs.yaml",
        (secret: string) => `settings:\n  admin-email: admin@example.com\n  ${secret}: x\n`,
      ],
    ])("never repeats a secret-shaped name in a problem: %s", (_, file, text) => {
      const secret = fakeSecret("github-token");
      const found = problems(tree({ [`${T}/${file}`]: text(secret) }));
      expect(found.length).toBeGreaterThan(1);
      expect(JSON.stringify(found)).not.toContain(secret.slice(4, 20));
    });

    it("refuses a secret in sample inputs", () => {
      const text = `settings:\n  admin-email: admin@example.com\n  site-title: ${fakeSecret("sk-key")}\n`;
      expect(problems(tree({ [`${T}/sample-inputs.yaml`]: text }))).toContainEqual({
        path: `${T}/sample-inputs.yaml`,
        message: expect.stringMatching(/looks like an `sk-` API key/),
      });
    });
  });

  describe("template.yaml and sample-inputs.yaml", () => {
    it("reports a template's schema problems with their fields", () => {
      const yaml = templateYaml((t) => {
        t.resources.memoryMb.minimum = 4096;
      });
      expect(problems(tree({ [`${T}/template.yaml`]: yaml }))).toEqual([
        {
          path: `${T}/template.yaml`,
          message: expect.stringMatching(/^resources\.memoryMb\.minimum: /),
        },
      ]);
    });

    it("reports YAML that doesn't parse with its line", () => {
      const found = problems(tree({ [`${T}/template.yaml`]: "id: sample-app\nname: [x\n" }));
      expect(found).toEqual([
        { path: `${T}/template.yaml`, message: expect.stringMatching(/^line \d+: /) },
      ]);
    });

    it("refuses sample inputs that fail the inputs schema", () => {
      const text = "settings:\n  colour: blue\n  theme: blue\n";
      expect(problems(tree({ [`${T}/sample-inputs.yaml`]: text }))).toEqual([
        { path: `${T}/sample-inputs.yaml`, message: expect.stringMatching(/^settings\.colour: /) },
        {
          path: `${T}/sample-inputs.yaml`,
          message: expect.stringMatching(/^settings\.theme: must be one of/),
        },
        {
          path: `${T}/sample-inputs.yaml`,
          message: expect.stringMatching(/^settings\.site-url: /),
        },
        {
          path: `${T}/sample-inputs.yaml`,
          message: expect.stringMatching(/^settings\.admin-email: /),
        },
      ]);
    });
  });

  it("reports every problem across the tree, not the first only", () => {
    const files = tree({
      "catalog.yaml": "schemaVersion: 3\n",
      [`${T}/files/Dockerfile`]: "FROM nginx",
      [`${T}/files/.env`]: fakeSecret("password-assignment"),
      "templates/broken/template.yaml": "id: Broken\n",
      "templates/broken/sample-inputs.yaml": "settings: {}\n",
    });
    expect([...new Set(problems(files).map((problem) => problem.path))]).toEqual([
      "catalog.yaml",
      "templates/broken/template.yaml",
      `${T}/files/.env`,
      `${T}/files/Dockerfile`,
    ]);
  });
});

/** How many files the fixture template holds. */
function fixtureFiles(): number {
  return [...fixture.keys()].filter((path) => path.startsWith(`${T}/`)).length;
}
