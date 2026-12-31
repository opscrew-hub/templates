import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { readTree } from "../../scripts/read-tree";
import {
  type CatalogEntry,
  findSecretShapes,
  type Generation,
  GIT_HOSTS,
  generate,
  gitHostLimits,
  validateCatalog,
} from "./index";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const CORE = "0.2.18";

let entries: CatalogEntry[];

beforeAll(async () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const result = validateCatalog(await readTree(root, ["catalog.yaml", "catalog", "templates"]));
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  entries = result.templates;
}, 60_000);

function entry(id: string): CatalogEntry {
  const found = entries.find(({ template }) => template.id === id);
  if (found === undefined) throw new Error(`no template ${id}`);
  return found;
}

/** `one` generated for core 0.2.18 on `gitHost`, with `change` over its sample inputs. */
function on(
  one: CatalogEntry,
  gitHost?: string,
  change: Record<string, unknown> = {},
  template = one.template,
): Generation {
  const result = generate(
    template,
    one.files,
    { ...(one.sampleInputs as Record<string, unknown>), ...change },
    {
      commit: COMMIT,
      coreVersion: CORE,
      target: template.targets[0],
      ...(gitHost !== undefined && { gitHost }),
    } as never,
  );
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.generation;
}

/** The sample LinuxGSM game with RCON, so its output has every part an agent takes. */
const RCON = () => ({
  linuxgsm: {
    ...(entry("linuxgsm-game-server").sampleInputs as { linuxgsm: object }).linuxgsm,
    rconPort: 19999,
  },
});

describe("generation for the project's Git host", () => {
  it("gives every host exactly what it gives without one, for every template", () => {
    for (const one of entries) {
      for (const host of GIT_HOSTS) {
        expect(on(one, host), `${one.template.id} on ${host}`).toEqual(on(one));
        expect(gitHostLimits(one.template, host)).toEqual([]);
      }
    }
  });

  it("writes no host's workflow, runner label, CI secret or project link, and no secret", () => {
    for (const one of entries) {
      const { files, variables } = on(one, "gitea");
      const text = Object.values(files).join("\n");
      const id = one.template.id;
      expect(
        Object.keys(files).filter((path) => /^\.(github|gitea|forgejo|gitlab)/.test(path)),
        id,
      ).toEqual([]);
      expect(text, id).not.toMatch(/\bruns-on:|\$\{\{\s*(secrets|vars|github)\.|\bCI_JOB_TOKEN\b/);
      expect(text, id).not.toMatch(/raw\.githubusercontent\.com\/\$|GITHUB_(TOKEN|REPOSITORY)\b/);
      const values = [...Object.values(files), ...Object.values(variables)];
      expect(values.flatMap(findSecretShapes), id).toEqual([]);
    }
  });

  it("refuses a host OpsCrew doesn't publish to", () => {
    const one = entry("n8n");
    const result = generate(one.template, one.files, one.sampleInputs, {
      commit: COMMIT,
      gitHost: "bitbucket" as never,
    });
    expect(result).toEqual({
      ok: false,
      problems: [
        { path: "gitHost", message: "must be one of: `github`, `gitlab`, `forgejo`, `gitea`" },
      ],
    });
  });
});

describe("a game's agent", () => {
  it.each(GIT_HOSTS)("gets the RCON of a LinuxGSM game on %s", (host) => {
    const generation = on(entry("linuxgsm-game-server"), host, RCON());
    expect(generation.gameAgent).toMatchObject({ rcon: { port: 19999 } });
    // OpsCrew makes the password itself, on every host.
    expect(generation.generatedSecrets).not.toContain("RCON_PASSWORD");
    expect(generation).not.toHaveProperty("gitHostLimits");
  });

  it.each(GIT_HOSTS)("gets the query of a Docker game on %s", (host) => {
    const one = entry("game-cs2");
    // The agent answers a query only with `status` among its actions.
    const template = structuredClone(one.template);
    const game = template.extensions?.gamesrv as { allowedActions: string[] };
    game.allowedActions = [...new Set([...game.allowedActions, "status"])];
    expect(on(one, host, {}, template).gameAgent).toEqual({
      query: { protocol: "a2s", port: 27015 },
    });
  });
});

describe("docs/git-hosts.md", () => {
  it("names every host with its publish command", () => {
    const text = readFileSync(new URL("../../docs/git-hosts.md", import.meta.url), "utf8");
    for (const host of GIT_HOSTS) expect(text).toContain(`--to ${host}`);
  });
});
