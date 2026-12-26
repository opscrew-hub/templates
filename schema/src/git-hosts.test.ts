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
  templateRuntime,
  validateCatalog,
} from "./index";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const CORE = "0.2.18";
const ELSEWHERE = GIT_HOSTS.filter((host) => host !== "github");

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
  it("gives GitHub exactly what it gives without a host, for every template", () => {
    for (const one of entries) expect(on(one, "github"), one.template.id).toEqual(on(one));
  });

  it("gives every host the same starter files, declared app and secrets", () => {
    for (const one of entries) {
      const github = on(one, "github");
      for (const host of ELSEWHERE) {
        const there = on(one, host);
        const label = `${one.template.id} on ${host}`;
        expect(there.files, label).toEqual(github.files);
        expect(there.declared, label).toEqual(github.declared);
        expect(there.variables, label).toEqual(github.variables);
        expect(there.blockers, label).toEqual(github.blockers);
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

describe("a web app on another host", () => {
  it.each(["gitea", "gitlab"])("has no limits on %s, new or upgraded", (host) => {
    const one = entry("n8n");
    const created = on(one, host);
    expect(created).not.toHaveProperty("gitHostLimits");
    const upgraded = on(one, host, {}, { ...one.template, version: "99.0.0" });
    expect(upgraded.source.version).toBe("99.0.0");
    expect(upgraded).not.toHaveProperty("gitHostLimits");
    expect(upgraded.generatedSecrets).toEqual(created.generatedSecrets);
    expect(upgraded.files).toEqual(created.files);
  });
});

describe("a LinuxGSM game on another host", () => {
  it("offers the agent's RCON on GitHub", () => {
    const generation = on(entry("linuxgsm-game-server"), "github", RCON());
    expect(generation.gameAgent).toMatchObject({ rcon: { port: 19999 } });
    expect(generation).not.toHaveProperty("gitHostLimits");
  });

  it.each(ELSEWHERE)("deploys on %s, says its agent can't, and offers it nothing", (host) => {
    const one = entry("linuxgsm-game-server");
    const generation = on(one, host, RCON());
    expect(generation.blockers).toEqual([]);
    expect(generation.gitHostLimits).toEqual(gitHostLimits(one.template, host));
    expect(generation.gitHostLimits).toEqual([expect.stringMatching(/only with GitHub Actions/)]);
    expect(generation).not.toHaveProperty("gameAgent");
    expect(generation.generatedSecrets).not.toContain("RCON_PASSWORD");
    const upgraded = on(one, host, RCON(), { ...one.template, version: "v99.0.0" });
    expect(upgraded.gitHostLimits).toEqual(generation.gitHostLimits);
    expect(upgraded.files).toEqual(generation.files);
  });
});

describe("a Docker game on another host", () => {
  it.each(ELSEWHERE)("keeps its agent on %s", (host) => {
    const one = entry("game-cs2");
    // The agent answers a query only with `status` among its actions.
    const template = structuredClone(one.template);
    const game = template.extensions?.gamesrv as { allowedActions: string[] };
    game.allowedActions = [...new Set([...game.allowedActions, "status"])];
    const github = on(one, "github", {}, template);
    expect(github.gameAgent).toEqual({ query: { protocol: "a2s", port: 27015 } });
    expect(gitHostLimits(template, host)).toEqual([]);
    expect(on(one, host, {}, template).gameAgent).toEqual(github.gameAgent);
  });

  it("limits only LinuxGSM games that have actions", () => {
    for (const { template } of entries) {
      const allowed = template.extensions?.gamesrv?.allowedActions;
      expect(gitHostLimits(template, "gitlab").length > 0, template.id).toBe(
        templateRuntime(template) === "linuxgsm" && Array.isArray(allowed) && allowed.length > 0,
      );
    }
    expect(entries.some(({ template }) => templateRuntime(template) === "linuxgsm")).toBe(true);
  });
});

describe("docs/git-hosts.md", () => {
  it("names every host with its publish command", () => {
    const text = readFileSync(new URL("../../docs/git-hosts.md", import.meta.url), "utf8");
    for (const host of GIT_HOSTS) expect(text).toContain(`--to ${host}`);
  });
});
