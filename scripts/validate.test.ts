import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { bytes, FIXTURE_CATALOG, fixtureTree } from "../schema/src/__fixtures__/catalog";
import { type CoreSchema, LATEST_CORE, LINUXGSM_CORE, NEXT_CORE } from "./core-check";
import { main, stoppedFolders, validateTree } from "./validate";

const TEMPLATE = "templates/sample-app/template.yaml";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

/** A consoles' file that classifies no game, for a catalog without games. */
const NO_CONSOLES =
  'schemaVersion: 1\nlinuxgsm: v26.6.0\nread: "2026-12-25"\nsources: {}\nprofiles: {}\ngames: {}\ntemplates: {}\n';

/** A settings' file with no template, for a catalog without games. */
const NO_SETTINGS =
  'schemaVersion: 1\nread: "2026-12-25"\nsources: {}\nprofiles: {}\ntemplates: {}\n';

/** The fixture tree with its template's parsed `template.yaml` changed. */
// biome-ignore lint/suspicious/noExplicitAny: tests change the parsed YAML freely.
async function treeWith(change: (template: any) => void): Promise<Map<string, Uint8Array>> {
  const tree = await fixtureTree();
  const template = parse(new TextDecoder().decode(tree.get(TEMPLATE)));
  change(template);
  tree.set(TEMPLATE, bytes(stringify(template)));
  return tree;
}

/** Runs `main` and keeps what it prints. */
async function cli(args: string[]): Promise<{ code: number; out: string[] }> {
  const out: string[] = [];
  const code = await main(args, {
    root: FIXTURE_CATALOG,
    commit: COMMIT,
    print: (l) => out.push(l),
  });
  return { code, out };
}

describe("validateTree", () => {
  it("validates, generates and core-checks the fixture template", async () => {
    const result = validateTree(await fixtureTree(), COMMIT);
    expect(result.problems).toEqual([]);
    expect(result.generated).toEqual([
      { id: "sample-app", sha256: expect.stringMatching(/^[0-9a-f]{64}$/), blockers: ["G3"] },
    ]);
  });

  it("checks each template's output for the next core against that core's schema", async () => {
    const seen: CoreSchema[] = [];
    const record = (_: unknown, core: CoreSchema) => {
      seen.push(core);
      return core === NEXT_CORE
        ? { ok: false as const, problems: ["app.publicPorts: expected array"] }
        : { ok: true as const };
    };
    const result = validateTree(await fixtureTree(), COMMIT, record);
    expect(seen).toEqual(["v0.2.14", NEXT_CORE, "0.2.18", "0.2.18"]);
    expect(result.problems).toEqual([
      {
        path: TEMPLATE,
        message:
          "its generated opscrew/declared.yaml for core 0.2.15 doesn't fit the core's declared.schema.json (0.2.15): app.publicPorts: expected array",
      },
    ]);
  });

  it("names the folders a Portainer can't copy while the app is stopped", () => {
    const volumes = [
      { name: "data" },
      { name: "models", snapshot: "none" },
      { name: "database", snapshot: "stopped" },
    ];
    expect(stoppedFolders({ storage: { volumes } })).toEqual([
      "storage.volumes: database can't have `snapshot: stopped` on a Portainer",
    ]);
    expect(stoppedFolders({ storage: { files: { snapshot: "stopped" } } })).toEqual([
      "storage.files: can't have `snapshot: stopped` on a Portainer",
    ]);
    expect(stoppedFolders({ storage: { files: { snapshot: "live" } } })).toEqual([]);
    expect(stoppedFolders({})).toEqual([]);
  });

  it("takes a catalog without templates", () => {
    const result = validateTree(
      new Map([
        ["catalog.yaml", bytes("schemaVersion: 1\n")],
        ["catalog/game-controls.yaml", bytes("schemaVersion: 1\ndescriptors: []\n")],
        ["catalog/game-consoles.yaml", bytes(NO_CONSOLES)],
        ["catalog/game-settings.yaml", bytes(NO_SETTINGS)],
      ]),
      COMMIT,
    );
    expect(result).toEqual({ problems: [], generated: [] });
  });

  it.each([
    "catalog/game-controls.yaml",
    "catalog/game-consoles.yaml",
    "catalog/game-settings.yaml",
  ])("fails closed when %s is missing", async (path) => {
    const tree = await fixtureTree();
    tree.delete(path);
    const result = validateTree(tree, COMMIT);
    expect(result.generated).toEqual([]);
    expect(result.problems).toEqual([{ path, message: expect.stringMatching(/^is missing/) }]);
  });

  it("reports the catalog's problems with their paths, and generates nothing then", async () => {
    const tree = await fixtureTree();
    tree.delete("catalog.yaml");
    const result = validateTree(tree, COMMIT);
    expect(result.generated).toEqual([]);
    expect(result.problems).toEqual([
      { path: "catalog.yaml", message: expect.stringMatching(/^is missing/) },
    ]);
  });

  it("reports a storage folder outside the working folder on the template, before generating", async () => {
    const tree = await treeWith((t) => {
      t.storage[0].path = "/var/lib/sample";
    });
    const result = validateTree(tree, COMMIT);
    expect(result.problems).toEqual([
      {
        path: TEMPLATE,
        message: expect.stringMatching(
          /^storage\[0\]\.path: isn't inside the template's `workdir`/,
        ),
      },
    ]);
    expect(result.generated).toEqual([]);
  });

  it("reports a generated declared app the core's schema refuses, on the template", async () => {
    const refuse = () => ({ ok: false as const, problems: ["app.port: expected number"] });
    const result = validateTree(await fixtureTree(), COMMIT, refuse);
    expect(result.problems).toEqual([
      {
        path: TEMPLATE,
        message:
          "its generated opscrew/declared.yaml doesn't fit the core's declared.schema.json (v0.2.14): app.port: expected number",
      },
      {
        path: TEMPLATE,
        message:
          "its generated opscrew/declared.yaml for core 0.2.15 doesn't fit the core's declared.schema.json (0.2.15): app.port: expected number",
      },
      ...["server", "portainer"].map((target) => ({
        path: TEMPLATE,
        message: `its generated opscrew/declared.yaml for core 0.2.18 on a ${target} doesn't fit the core's declared.schema.json (0.2.18): app.port: expected number`,
      })),
    ]);
    expect(result.generated).toEqual([]);
  });

  it("skips older core checks when G9 is present and checks bare-metal linuxgsm against 0.2.16", () => {
    const seen: CoreSchema[] = [];
    const tree = new Map<string, Uint8Array>([
      ["catalog.yaml", bytes("schemaVersion: 1\n")],
      ["catalog/game-controls.yaml", bytes("schemaVersion: 1\ndescriptors: []\n")],
      ["catalog/game-consoles.yaml", bytes(NO_CONSOLES)],
      ["catalog/game-settings.yaml", bytes(NO_SETTINGS)],
      [
        "templates/linuxgsm-game-server/template.yaml",
        bytes(
          [
            "id: linuxgsm-game-server",
            "name: LinuxGSM Game Server",
            "summary: Bare-metal LinuxGSM game server.",
            "category: game",
            "stage: available",
            "runtime: linuxgsm",
            "picker: linuxgsm",
            "upstream:",
            "  homepage: https://linuxgsm.com",
            "  source: https://github.com/GameServerManagers/LinuxGSM",
            "  licence: MIT",
            'version: "v26.6.0"',
            "images: {}",
            "resources:",
            "  memoryMb:",
            "    minimum: 2048",
            "    recommended: 4096",
            "  diskGb: 25",
            "targets:",
            "  - server",
            "actions:",
            "  - deploy",
            "  - logs",
            "",
          ].join("\n"),
        ),
      ],
      [
        "templates/linuxgsm-game-server/sample-inputs.yaml",
        bytes(
          [
            "settings: {}",
            "linuxgsm:",
            "  shortname: armar",
            "  appSlug: armar-1",
            "  ports:",
            "    - port: 2001",
            "      protocol: udp",
            "      purpose: Game traffic",
            "",
          ].join("\n"),
        ),
      ],
    ]);
    const result = validateTree(tree, COMMIT, (_declared, core) => {
      seen.push(core);
      return { ok: true };
    });
    expect(result.problems).toEqual([]);
    expect(seen).toEqual([LINUXGSM_CORE]);
    expect(result.generated).toEqual([
      {
        id: "linuxgsm-game-server",
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        blockers: ["G9"],
      },
    ]);
  });

  it("skips older core checks when G10 is present and checks mailcow against 0.2.18", () => {
    const seen: CoreSchema[] = [];
    const tree = new Map<string, Uint8Array>([
      ["catalog.yaml", bytes("schemaVersion: 1\n")],
      ["catalog/game-controls.yaml", bytes("schemaVersion: 1\ndescriptors: []\n")],
      ["catalog/game-consoles.yaml", bytes(NO_CONSOLES)],
      ["catalog/game-settings.yaml", bytes(NO_SETTINGS)],
      [
        "templates/mailcow/template.yaml",
        bytes(
          [
            "id: mailcow",
            "name: mailcow",
            "summary: Dedicated mail server.",
            "category: mail",
            "stage: available",
            "runtime: mailcow",
            "upstream:",
            "  homepage: https://mailcow.email",
            "  source: https://github.com/mailcow/mailcow-dockerized",
            "  licence: GPL-3.0-only",
            "version: 2026-12a",
            "images: {}",
            "resources:",
            "  memoryMb:",
            "    minimum: 6144",
            "    recommended: 8192",
            "  diskGb: 20",
            "mail:",
            "  inbound: true",
            "  outbound: true",
            "  records: [mx, spf, dkim, dmarc, ptr]",
            "targets: [server]",
            "actions: [deploy, restore, destroy]",
            "",
          ].join("\n"),
        ),
      ],
      [
        "templates/mailcow/sample-inputs.yaml",
        bytes(
          [
            "settings: {}",
            "mailcow:",
            "  hostname: mail.example.com",
            "  domain: example.com",
            "  timezone: Europe/Berlin",
            "",
          ].join("\n"),
        ),
      ],
    ]);
    const result = validateTree(tree, COMMIT, (_declared, core) => {
      seen.push(core);
      return { ok: true };
    });
    expect(result.problems).toEqual([]);
    expect(seen).toEqual([LATEST_CORE]);
    expect(result.generated).toEqual([
      {
        id: "mailcow",
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        blockers: ["G10"],
      },
    ]);
  });
});

describe("pnpm validate", () => {
  it("checks the whole tree and prints each template's result", async () => {
    const { code, out } = await cli([]);
    expect(code).toBe(0);
    expect(out).toEqual([
      expect.stringMatching(/^templates\/sample-app: generated, sha256 [0-9a-f]{64}, blockers G3$/),
      "1 template checked, no problems.",
    ]);
  });

  it("checks one template's folder with catalog.yaml", async () => {
    const { code, out } = await cli(["templates/sample-app/"]);
    expect(code).toBe(0);
    expect(out.at(-1)).toBe("1 template checked, no problems.");
  });

  it("gives the same SHA-256 for one folder as for the whole tree", async () => {
    const whole = await cli([]);
    const one = await cli(["templates/sample-app"]);
    expect(one.out[0]).toBe(whole.out[0]);
  });

  it("exits 1 for a folder that isn't a template's", async () => {
    for (const path of [
      "templates/missing",
      "schema",
      "../outside",
      "templates/sample-app/files",
    ]) {
      const { code, out } = await cli([path]);
      expect(code, path).toBe(1);
      expect(out.join("\n"), path).toMatch(/templates\/<id>|has no files/);
    }
  });

  it("exits 1 with more than one path", async () => {
    expect((await cli(["templates/a", "templates/b"])).code).toBe(1);
  });
});
