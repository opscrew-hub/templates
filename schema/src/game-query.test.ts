import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { readTree } from "../../scripts/read-tree";
import {
  type CatalogEntry,
  declaredApp,
  type Generation,
  gameQueryFor,
  generate,
  inputsSchemaFor,
  type Template,
  TemplateSchema,
  validateCatalog,
} from "./index";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const GATE = "0.2.18";

let entries: Map<string, CatalogEntry>;

beforeAll(async () => {
  const result = validateCatalog(
    await readTree(ROOT, [
      "catalog.yaml",
      ...["linuxgsm-game-server", "game-rust", "game-mc", "game-sdtd"].map(
        (id) => `templates/${id}`,
      ),
    ]),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  entries = new Map(result.templates.map((entry) => [entry.template.id, entry]));
}, 30_000);

function entry(id: string): CatalogEntry {
  const found = entries.get(id);
  if (found === undefined) throw new Error(`templates/${id} is valid`);
  return found;
}

type Block = Record<string, unknown>;

/** `id`'s template with its `gamesrv` block changed. */
function template(id: string, change: (block: Block) => void = () => {}): Template {
  const copy = structuredClone(entry(id).template);
  change(copy.extensions?.gamesrv as Block);
  return copy;
}

/** Lets the template's agent answer `status`. */
const allowStatus = (block: Block) => {
  block.allowedActions = [...(block.allowedActions as string[]), "status"];
};

function run(t: Template, inputs: unknown, coreVersion: string | undefined = GATE): Generation {
  const result = generate(t, entry(t.id).files, inputs, {
    commit: COMMIT,
    ...(coreVersion !== undefined && { coreVersion }),
  });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.generation;
}

/** The LinuxGSM template's inputs for one server: its game, its public UDP ports and its id. */
function native(shortname: string, ports: number[], extra: Record<string, unknown> = {}) {
  return {
    settings: {
      "agent-gamesrv-url": "https://dashboard.example.com/m/gamesrv",
      "agent-server-id": "00000000-0000-4000-8000-000000000000",
    },
    linuxgsm: {
      shortname,
      ports: ports.map((port) => ({ port, protocol: "udp", purpose: "Game traffic." })),
    },
    ...extra,
  };
}

const LGSM = "linuxgsm-game-server";

describe("the plan's agent query on bare-metal LinuxGSM", () => {
  it("asks Arma Reforger on the port the owner gives, and publishes no port for it", () => {
    const t = template(LGSM, allowStatus);
    const generation = run(t, native("armar", [2001], { queryPort: 17777 }));
    expect(generation.gameAgent).toEqual({ query: { protocol: "a2s", port: 17777 } });
    expect(declaredApp(generation.declared).app.publicPorts?.map((p) => p.port)).toEqual([2001]);
    expect(generation.requirements.ports?.map((p) => p.port)).toEqual([2001]);
  });

  it("writes none for Arma Reforger without the owner's port, never guessing it from its ports", () => {
    const t = template(LGSM, allowStatus);
    expect(run(t, native("armar", [2001, 17777]))).not.toHaveProperty("gameAgent");
  });

  it("asks a second A2S game on its default port, or the owner's", () => {
    const t = template(LGSM, allowStatus);
    expect(run(t, native("rust", [28015, 28017])).gameAgent?.query?.port).toBe(28017);
    expect(
      run(t, native("rust", [28015, 28017], { queryPort: 28099 })).gameAgent?.query?.port,
    ).toBe(28099);
  });

  it("gives each of several servers its own port, never another's default", () => {
    const t = template(LGSM, allowStatus);
    expect(run(t, native("rust", [28015, 28017])).gameAgent?.query?.port).toBe(28017);
    expect(run(t, native("rust", [28115, 28117]))).not.toHaveProperty("gameAgent");
    expect(
      run(t, native("rust", [28115, 28117], { queryPort: 28117 })).gameAgent?.query?.port,
    ).toBe(28117);
  });

  it("doesn't take a TCP port of the same number for the default", () => {
    const inputs = native("rust", [28015]);
    inputs.linuxgsm.ports.push({ port: 28017, protocol: "tcp", purpose: "Game traffic." });
    expect(run(template(LGSM, allowStatus), inputs)).not.toHaveProperty("gameAgent");
  });

  it.each(["mc", "sdtd", "constructor"])(
    "writes none for %s, which isn't verified to answer, and takes no query port",
    (shortname) => {
      const t = template(LGSM, allowStatus);
      expect(run(t, native(shortname, [25565]))).not.toHaveProperty("gameAgent");
      const refused = inputsSchemaFor(t).safeParse(native(shortname, [25565], { queryPort: 1234 }));
      expect(refused.error?.issues.map((issue) => issue.path)).toEqual([["queryPort"]]);
    },
  );
});

describe("the plan's agent query with Docker", () => {
  it("names the port in the game's container and leaves the published ports as they were", () => {
    const { sampleInputs } = entry("game-rust");
    const generation = run(template("game-rust", allowStatus), sampleInputs);
    expect(generation.gameAgent).toEqual({ query: { protocol: "a2s", port: 28017 } });
    expect(generation.declared).toEqual(run(template("game-rust"), sampleInputs).declared);
  });

  it("may name a port the template doesn't publish, which stays unpublished", () => {
    const { sampleInputs } = entry("game-rust");
    const t = template("game-rust", (block) => {
      allowStatus(block);
      block.query = { protocol: "a2s", port: 27999 };
    });
    expect(TemplateSchema.safeParse(t).success).toBe(true);
    const generation = run(t, sampleInputs);
    expect(generation.gameAgent?.query?.port).toBe(27999);
    expect(declaredApp(generation.declared).app.publicPorts?.map((p) => p.port)).not.toContain(
      27999,
    );
  });

  it("writes none for Minecraft, verified not to answer A2S, or 7 Days to Die, unknown", () => {
    expect(gameQueryFor(entry("game-mc").template)).toBe(false);
    expect(gameQueryFor(entry("game-sdtd").template)).toBeUndefined();
    for (const id of ["game-mc", "game-sdtd"]) {
      expect(run(template(id, allowStatus), entry(id).sampleInputs)).not.toHaveProperty(
        "gameAgent",
      );
    }
  });
});

describe("when the query is written", () => {
  it("is only from core 0.2.18: below it, the bytes are those of a template without the fact", () => {
    for (const [id, inputs] of [
      ["game-rust", entry("game-rust").sampleInputs],
      [LGSM, native("rust", [28015, 28017])],
    ] as const) {
      const t = template(id, allowStatus);
      const old = template(id, (block) => {
        allowStatus(block);
        delete block.query;
        delete block.queries;
      });
      for (const coreVersion of [undefined, "0.2.14", "0.2.15", "0.2.17"]) {
        const at = (from: Template) => {
          const result = generate(from, entry(id).files, inputs, {
            commit: COMMIT,
            ...(coreVersion !== undefined && { coreVersion }),
          });
          return JSON.stringify(result);
        };
        expect(at(t)).toBe(at(old));
      }
      expect(run(t, inputs)).toHaveProperty("gameAgent");
      expect(run(t, inputs, "0.3.0")).toHaveProperty("gameAgent");
      expect(run(old, inputs)).not.toHaveProperty("gameAgent");
    }
  });

  it("is only where the template's agent allows `status`, which generation never adds", () => {
    const { sampleInputs } = entry("game-rust");
    expect(run(template("game-rust"), sampleInputs)).not.toHaveProperty("gameAgent");
    expect(
      JSON.stringify(run(template("game-rust", allowStatus), sampleInputs).gameAgent),
    ).not.toContain("status");
  });

  it("keeps the owner's port when generated again from its record", () => {
    const t = template(LGSM, allowStatus);
    const first = run(t, native("armar", [2001], { queryPort: 17800 }));
    expect(first.inputsRecorded.queryPort).toBe(17800);
    const later = template(LGSM, (block) => {
      allowStatus(block);
      (block.queries as Block).armar = { protocol: "a2s", port: 17777 };
    });
    expect(run(later, first.inputsRecorded).gameAgent?.query?.port).toBe(17800);
    expect(run(t, first.inputsRecorded)).toEqual(first);
  });
});

describe("the template's query facts", () => {
  const issues = (t: Template) =>
    TemplateSchema.safeParse(t).error?.issues.map(({ path, message }) => [path.join("."), message]);

  it("are only under `extensions`, where earlier versions of this schema take any key", () => {
    for (const [id, keys] of [
      ["game-rust", ["console", "rcon"]],
      [LGSM, ["console"]],
    ] as const) {
      const { extensions: _, ...rest } = entry(id).template;
      expect(JSON.stringify(rest)).not.toContain('"a2s"');
      expect(Object.keys(rest.game ?? {}).sort()).toEqual(keys);
    }
  });

  it.each([
    { protocol: "a2s", port: 0 },
    { protocol: "a2s", port: 65536 },
    { protocol: "gamespy", port: 1 },
    { port: 27015 },
    { protocol: "a2s", host: "10.0.0.1" },
    true,
    "a2s",
  ])("refuse %j", (query) => {
    const [first] = issues(template("game-rust", (block) => (block.query = query))) ?? [];
    expect(first?.[0]).toMatch(/^extensions\.gamesrv\.query/);
  });

  it("take `query` for one game and `queries` for the picker's, not the other way round", () => {
    expect(issues(template("game-rust", (block) => (block.queries = {})))).toEqual([
      ["extensions.gamesrv.queries", expect.stringContaining("only for `runtime: linuxgsm`")],
    ]);
    expect(issues(template(LGSM, (block) => (block.query = false)))).toEqual([
      ["extensions.gamesrv.query", expect.stringContaining("under `queries`")],
    ]);
  });
});
