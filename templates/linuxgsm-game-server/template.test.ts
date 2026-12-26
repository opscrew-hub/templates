import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  type CatalogEntry,
  DECLARED_FILE,
  declaredApp,
  generate,
  validateCatalog,
} from "../../schema/src/index";
import { coreCheck, LINUXGSM_CORE } from "../../scripts/core-check";
import { readTree } from "../../scripts/read-tree";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

let entry: CatalogEntry;

beforeAll(async () => {
  const result = validateCatalog(
    await readTree(ROOT, ["catalog.yaml", "templates/linuxgsm-game-server"]),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  const [found] = result.templates;
  if (found === undefined) throw new Error("templates/linuxgsm-game-server is valid");
  entry = found;
});

describe("the universal linuxgsm-game-server template", () => {
  it("declares bare-metal linuxgsm runtime, linuxgsm picker, server-only target, and empty images", () => {
    expect(entry.template.id).toBe("linuxgsm-game-server");
    expect(entry.template.name).toBe("LinuxGSM Game Server");
    expect(entry.template.category).toBe("game");
    expect(entry.template.stage).toBe("available");
    expect(entry.template.runtime).toBe("linuxgsm");
    expect(entry.template.picker).toBe("linuxgsm");
    expect(entry.template.targets).toEqual(["server"]);
    expect(entry.template.images).toEqual({});
    expect(entry.template.game).toEqual({ console: "linuxgsm" });
  });

  it("wires GameSrv agent settings and agent token secret matching game-* conventions", () => {
    expect(entry.template.settings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "agent-gamesrv-url",
          env: "GAMESRV_URL",
          type: "string",
          required: true,
        }),
        expect.objectContaining({
          key: "agent-server-id",
          env: "GAMESRV_SERVER_ID",
          type: "string",
          required: true,
        }),
      ]),
    );
    expect(entry.template.secrets).toEqual([
      expect.objectContaining({
        key: "agent-token",
        env: "GAMESRV_AGENT_TOKEN",
        source: "agent",
        module: "gamesrv",
      }),
    ]);
  });

  it("emits G9 below 0.2.16 and clears G9 at 0.2.16, with no Dockerfile", () => {
    const pre = generate(entry.template, entry.files, entry.sampleInputs, {
      commit: COMMIT,
      coreVersion: "0.2.15",
    });
    expect(pre.ok).toBe(true);
    if (!pre.ok) return;
    expect(pre.generation.blockers.map((b) => b.code)).toEqual(["G9"]);
    expect(pre.generation.files.Dockerfile).toBeUndefined();

    const at0216 = generate(entry.template, entry.files, entry.sampleInputs, {
      commit: COMMIT,
      coreVersion: "0.2.16",
    });
    expect(at0216.ok).toBe(true);
    if (!at0216.ok) return;
    expect(at0216.generation.blockers).toEqual([]);
    expect(at0216.generation.files.Dockerfile).toBeUndefined();
    expect(at0216.generation.files["README.md"]).toContain("armarserver");
    expect(declaredApp(at0216.generation.declared).game).toEqual({
      runtime: "linuxgsm",
      linuxgsm: {
        serverScript: "armarserver",
        memoryMb: 4096,
      },
      console: "linuxgsm",
    });
    // The core names the game's folder itself, and refuses an absolute one here.
    expect(at0216.generation.declared).not.toHaveProperty("storage");
    expect(at0216.generation.agentSecrets).toEqual([
      { env: "GAMESRV_AGENT_TOKEN", module: "gamesrv" },
    ]);
    expect(coreCheck(parse(at0216.generation.files[DECLARED_FILE] ?? ""), LINUXGSM_CORE)).toEqual({
      ok: true,
    });
  });

  it("reports G9 when generated without a coreVersion", () => {
    const res = generate(entry.template, entry.files, entry.sampleInputs, { commit: COMMIT });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.generation.blockers.map((b) => b.code)).toEqual(["G9"]);
  });
});
