import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fixtureTree } from "../schema/src/__fixtures__/catalog";
import {
  type DeclaredApp,
  generate,
  LINUXGSM_APT_ALLOWLIST,
  validateCatalog,
} from "../schema/src/index";
import { CORE_TAG, coreCheck, LINUXGSM_CORE, NEXT_CORE } from "./core-check";

async function fixtureDeclared(): Promise<DeclaredApp> {
  const result = validateCatalog(await fixtureTree());
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  const [entry] = result.templates;
  if (entry === undefined) throw new Error("the fixture catalog has a template");
  const generated = generate(entry.template, entry.files, entry.sampleInputs, { commit: "test" });
  if (!generated.ok) throw new Error(JSON.stringify(generated.problems));
  return generated.generation.declared;
}

/** A declared app as the tests break it, on purpose. */
// biome-ignore lint/suspicious/noExplicitAny: the tests break the declared app on purpose.
type Loose = any;

/** A declared app with a change no generation makes, as the core's schema sees it. */
function broken(declared: DeclaredApp, change: (declared: Loose) => void): DeclaredApp {
  const copy = structuredClone(declared);
  change(copy);
  return copy;
}

describe("coreCheck", () => {
  it("names the core release tag the copied schema comes from", () => {
    expect(CORE_TAG).toBe("v0.2.14");
  });

  it("passes the smallest declared app", () => {
    expect(coreCheck({ schemaVersion: 1 })).toEqual({ ok: true });
  });

  it("passes the fixture template's generated declared app", async () => {
    expect(coreCheck(await fixtureDeclared())).toEqual({ ok: true });
  });

  it("fails a declared app without its schema version", async () => {
    const declared = broken(await fixtureDeclared(), (d) => {
      delete d.schemaVersion;
    });
    expect(coreCheck(declared)).toEqual({
      ok: false,
      problems: [expect.stringMatching(/^schemaVersion: /)],
    });
  });

  it.each([
    ["a build's reason", (d: Loose) => (d.app.build.reason = "Why."), /^app\.build\.reason: /],
    ["a build's workdir", (d: Loose) => (d.app.build.workdir = "/srv/app"), /^app\.build\.workdir/],
    ["a variable's source", (d: Loose) => (d.app.env[0].source = "user"), /^app\.env\[0\]\.source/],
    [
      "a service's version",
      (d: Loose) => (d.services[0].version = "11.4"),
      /^services\[0\]\.version/,
    ],
    [
      "a service's licence",
      (d: Loose) => (d.services[0].licence = "MIT"),
      /^services\[0\]\.licence/,
    ],
    ["a target", (d: Loose) => (d.target = { provider: "hetzner" }), /^target: /],
  ])("fails a declared app with %s, which design sets", async (_, change, problem) => {
    const result = coreCheck(broken(await fixtureDeclared(), change));
    expect(result).toEqual({ ok: false, problems: [expect.stringMatching(problem)] });
  });

  it("fails a declared app with a field name the core doesn't have", async () => {
    const declared = broken(await fixtureDeclared(), (d) => {
      d.app.healthpath = d.app.healthPath;
    });
    const result = coreCheck(declared);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.problems.join("\n")).toMatch(/app.*healthpath/);
  });

  it("fails a declared app with a service kind the core lacks", async () => {
    const declared = broken(await fixtureDeclared(), (d) => {
      d.services[0].kind = "cockroachdb";
    });
    expect(coreCheck(declared)).toEqual({
      ok: false,
      problems: [
        expect.stringMatching(/^services\[0\]\.kind: must be one of .*"postgres".*"mariadb"/),
      ],
    });
  });

  it("explains a service whose kind the core has with the problems of that kind's form", async () => {
    const declared = broken(await fixtureDeclared(), (d) => {
      d.services[0] = { kind: "postgres", memoryMb: "512" };
    });
    expect(coreCheck(declared)).toEqual({
      ok: false,
      problems: [expect.stringMatching(/^services\[0\]\.memoryMb: /)],
    });
  });

  it("fails a declared app with a value of the wrong type", async () => {
    const declared = broken(await fixtureDeclared(), (d) => {
      d.app.port = "8080";
    });
    expect(coreCheck(declared)).toEqual({
      ok: false,
      problems: [expect.stringMatching(/^app\.port: /)],
    });
  });

  it("fails a storage folder with parent traversal outside the app", async () => {
    const declared = broken(await fixtureDeclared(), (d) => {
      d.storage.files.dir = "../outside";
    });
    expect(coreCheck(declared)).toEqual({
      ok: false,
      problems: [expect.stringMatching(/^storage\.files\.dir: /)],
    });
  });
});

describe("coreCheck: a game's console, from core 0.2.15", () => {
  it.each([
    { console: "linuxgsm" },
    { console: "attach" },
    { console: "rcon", rcon: { port: 25575, passwordVar: "RCON_PASSWORD" } },
  ])("passes game %j in 0.2.15's schema", (game) => {
    expect(coreCheck({ schemaVersion: 1, game }, NEXT_CORE)).toEqual({ ok: true });
  });

  it("fails `game: {}`, which omits the required `console`", () => {
    expect(coreCheck({ schemaVersion: 1, game: {} }, NEXT_CORE)).toEqual({
      ok: false,
      problems: [expect.stringMatching(/^game\.console: /)],
    });
  });

  it("fails another console, invalid rcon fields, or a key `game` lacks", () => {
    expect(coreCheck({ schemaVersion: 1, game: { console: "stdin" } }, NEXT_CORE)).toEqual({
      ok: false,
      problems: [expect.stringMatching(/^game\.console: /)],
    });
    const extra = coreCheck(
      { schemaVersion: 1, game: { console: "attach", tmux: true } },
      NEXT_CORE,
    );
    expect(extra.ok).toBe(false);
    expect(!extra.ok && extra.problems.join("\n")).toMatch(/game.*tmux/);

    const badPort = coreCheck(
      {
        schemaVersion: 1,
        game: { console: "rcon", rcon: { port: 0, passwordVar: "RCON_PASSWORD" } },
      },
      NEXT_CORE,
    );
    expect(badPort.ok).toBe(false);
    expect(!badPort.ok && badPort.problems[0]).toMatch(/^game\.rcon\.port: /);

    const badVar = coreCheck(
      {
        schemaVersion: 1,
        game: { console: "rcon", rcon: { port: 25575, passwordVar: "1BAD" } },
      },
      NEXT_CORE,
    );
    expect(badVar.ok).toBe(false);
    expect(!badVar.ok && badVar.problems[0]).toMatch(/^game\.rcon\.passwordVar: /);

    const extraRcon = coreCheck(
      {
        schemaVersion: 1,
        game: {
          console: "rcon",
          rcon: { port: 25575, passwordVar: "RCON_PASSWORD", host: "127.0.0.1" },
        },
      },
      NEXT_CORE,
    );
    expect(extraRcon.ok).toBe(false);
    expect(!extraRcon.ok && extraRcon.problems.join("\n")).toMatch(/game\.rcon.*host/);
  });

  it("fails `game` in the released core's schema, which doesn't have it", () => {
    expect(coreCheck({ schemaVersion: 1, game: { console: "linuxgsm" } }).ok).toBe(false);
  });
});

describe("coreCheck: bare-metal LinuxGSM, from core 0.2.17", () => {
  it("pins LINUXGSM_CORE to 0.2.17 and verifies the 0.2.17 fixture SHA-256", () => {
    expect(LINUXGSM_CORE).toBe("0.2.17");
    const raw = readFileSync(
      new URL("./__fixtures__/core/0.2.17/declared.schema.json", import.meta.url),
    );
    const sha256 = createHash("sha256").update(raw).digest("hex");
    expect(sha256).toBe("f1e4d2058d286588f5e6d05c3fbffb25cc40d8783dfda839bf90cd5e51b23ea7");
  });

  it("passes game.runtime: linuxgsm with linuxgsm.serverScript and 0.2.17 aptPackages", () => {
    expect(
      coreCheck(
        {
          schemaVersion: 1,
          app: {
            healthCheck: { kind: "process" },
            publicPorts: [{ port: 2001, protocol: "udp", purpose: "Game traffic" }],
            memoryMb: 4096,
            env: [{ name: "GAMESRV_URL", secret: false }],
          },
          storage: { files: { dir: "/srv/gamesrv/armar" } },
          game: {
            runtime: "linuxgsm",
            linuxgsm: {
              serverScript: "armarserver",
              memoryMb: 4096,
              aptPackages: ["dos2unix", "dotnet-runtime-10.0", "mono-complete", "openjdk-25-jre"],
            },
            console: "linuxgsm",
          },
        },
        LINUXGSM_CORE,
      ),
    ).toEqual({ ok: true });
  });

  it("matches LINUXGSM_APT_ALLOWLIST to 0.2.17/declared.schema.json's 54-package aptPackages enum", () => {
    const schema = JSON.parse(
      readFileSync(
        new URL("./__fixtures__/core/0.2.17/declared.schema.json", import.meta.url),
        "utf8",
      ),
    ) as {
      properties: {
        game: {
          properties: {
            linuxgsm: { properties: { aptPackages: { items: { enum: string[] } } } };
          };
        };
      };
    };
    const coreEnum = schema.properties.game.properties.linuxgsm.properties.aptPackages.items.enum;
    expect(coreEnum).toHaveLength(54);
    expect(LINUXGSM_APT_ALLOWLIST).toEqual(coreEnum);
  });

  it("fails game.runtime: linuxgsm in 0.2.15's schema", () => {
    expect(
      coreCheck(
        {
          schemaVersion: 1,
          game: {
            runtime: "linuxgsm",
            linuxgsm: { serverScript: "armarserver" },
            console: "linuxgsm",
          },
        },
        NEXT_CORE,
      ).ok,
    ).toBe(false);
  });
});
