import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CatalogEntry, generate, validateCatalog } from "../../schema/src/index";
import { coreCheck, NEXT_CORE } from "../core-check";
import { readTree } from "../read-tree";
import { AGENT_COMMAND, GAME_ACTIONS, NODE_IMAGE } from "./generate";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The SHA-256 of GameSrv's built game agent at G221a's pin (with Minecraft Server List Ping via
 * `GAMESRV_PING_PORT`).
 */
const NATIVE_AGENT_SHA256 = "efecbac0c010eccc98ad22919b0a2ab3fff9c56773f727506535b0b160b09fef";

const ITZG_JAVA21_IMAGE = {
  repository: "docker.io/itzg/minecraft-server",
  tag: "2026.12.0-java21",
  digest: "sha256:b3f2444c7103216e6786d4bc4803881263e56a6820e2177db903fd2d7425a456",
};

const LOADERS = [
  { id: "game-minecraft-fabric", gameId: "minecraft-fabric", modLoader: "fabric", type: "FABRIC" },
  { id: "game-minecraft-forge", gameId: "minecraft-forge", modLoader: "forge", type: "FORGE" },
  {
    id: "game-minecraft-neoforge",
    gameId: "minecraft-neoforge",
    modLoader: "neoforge",
    type: "NEOFORGE",
  },
] as const;

let entries: Map<string, CatalogEntry>;
const sh = spawnSync("sh", ["-c", "exit 0"], { encoding: "utf8" }).status === 0;
const tmp = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "opscrew-mc-native-"));

beforeAll(async () => {
  const result = validateCatalog(
    await readTree(ROOT, ["catalog.yaml", ...LOADERS.map((l) => `templates/${l.id}`)]),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  entries = new Map(result.templates.map((entry) => [entry.template.id, entry]));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("native Minecraft loader templates (G221e)", () => {
  for (const loader of LOADERS) {
    describe(loader.id, () => {
      const entry = () => {
        const found = entries.get(loader.id);
        if (found === undefined) throw new Error(`${loader.id} missing from validated catalog`);
        return found;
      };
      const rawYaml = () => readFileSync(`${ROOT}/templates/${loader.id}/template.yaml`, "utf8");

      it("pins the verified itzg/minecraft-server Java 21 OCI index digest and stays stage: example", () => {
        const { template } = entry();
        expect(template.stage).toBe("example");
        expect(template.category).toBe("game");
        expect(template.images.app).toEqual(ITZG_JAVA21_IMAGE);
        expect(template.images.node).toEqual(NODE_IMAGE);
        expect(template.targets).toEqual(["server"]);
        expect(template.resources).toEqual({
          memoryMb: { minimum: 3072, recommended: 5120 },
          diskGb: 10,
        });
      });

      it("publishes 25565/tcp only, keeps RCON internal, and declares game.console: rcon", () => {
        const { template } = entry();
        expect(template.ports).toEqual([
          { port: 25565, protocol: "tcp", purpose: "Game traffic from players." },
        ]);
        expect(template.game).toEqual({
          console: "rcon",
          rcon: { port: 25575, passwordVar: "RCON_PASSWORD" },
        });
        const declaredEnvs = [
          ...(template.settings ?? []).map((s) => s.env),
          ...(template.secrets ?? []).map((s) => s.env),
        ];
        expect(declaredEnvs).not.toContain("RCON_PASSWORD");
      });

      it("sets app.capAdd to [SETUID, SETGID] and reports G3 + G8 below core 0.2.15, clearing both on 0.2.15", () => {
        const { template, files, sampleInputs } = entry();
        expect(template.app).toEqual({ capAdd: ["SETUID", "SETGID"] });

        const legacy = generate(template, files, sampleInputs, { commit: "0".repeat(40) });
        if (!legacy.ok) throw new Error(JSON.stringify(legacy.problems));
        expect(legacy.generation.blockers.map((b) => b.code)).toEqual(["G3", "G8"]);
        expect(legacy.generation.declared.app.capAdd).toBeUndefined();
        expect(legacy.generation.declared.game).toBeUndefined();
        expect(coreCheck(legacy.generation.declared)).toEqual({ ok: true });

        const next = generate(template, files, sampleInputs, {
          commit: "0".repeat(40),
          coreVersion: NEXT_CORE,
        });
        if (!next.ok) throw new Error(JSON.stringify(next.problems));
        expect(next.generation.blockers).toEqual([]);
        expect(next.generation.declared.app.capAdd).toEqual(["SETUID", "SETGID"]);
        expect(next.generation.declared.game).toEqual({
          console: "rcon",
          rcon: { port: 25575, passwordVar: "RCON_PASSWORD" },
        });
        expect(coreCheck(next.generation.declared, NEXT_CORE)).toEqual({ ok: true });
      });

      it("requires explicit EULA acceptance, pins LEVEL=world, and configures GAMESRV_PING_PORT=25565", () => {
        const { template, files, sampleInputs } = entry();
        const withoutEula = generate(
          template,
          files,
          {
            settings: {
              "agent-gamesrv-url": "https://dashboard.example.com/m/gamesrv",
              "agent-server-id": "00000000-0000-4000-8000-000000000000",
            },
          },
          { commit: "0".repeat(40) },
        );
        expect(withoutEula.ok).toBe(false);

        const generated = generate(template, files, sampleInputs, { commit: "0".repeat(40) });
        if (!generated.ok) throw new Error(JSON.stringify(generated.problems));
        expect(generated.generation.variables).toMatchObject({
          EULA: "TRUE",
          TYPE: loader.type,
          VERSION: "1.21.1",
          MEMORY: "4G",
          LEVEL: "world",
          ENABLE_RCON: "true",
          RCON_PORT: "25575",
          STOP_DURATION: "60",
          GAMESRV_DATA_DIR: "/data",
          GAMESRV_PING_PORT: "25565",
        });
        expect(generated.generation.variables).not.toHaveProperty("GAMESRV_INSTANCE");
        expect(generated.generation.agentSecrets).toEqual([
          { env: "GAMESRV_AGENT_TOKEN", module: "gamesrv" },
        ]);
      });

      it("declares extensions.gamesrv for docker-native with modLoader and modFolders", () => {
        const { template } = entry();
        expect(template.extensions?.gamesrv).toEqual({
          gameId: loader.gameId,
          engine: "docker-native",
          linuxgsmCode: null,
          rconSupported: true,
          srvSupported: true,
          a2sQueryProtection: false,
          editableConfigs: ["ops.json", "whitelist.json"],
          modFolders: ["mods"],
          modLoader: loader.modLoader,
          allowedActions: [...GAME_ACTIONS],
          saveCommand: "save-all flush",
          savePauseCommand: "save-off",
          saveResumeCommand: "save-on",
          broadcastCommand: "say {message}",
        });
        expect(template.workers).toEqual([
          { name: "agent", command: AGENT_COMMAND, memoryMb: 128 },
        ]);
      });

      it("carries the G221a game agent build byte-for-byte with LF line endings", () => {
        const { files } = entry();
        const agent = files["opscrew-game-agent.mjs"] ?? "";
        expect(agent.includes("\r")).toBe(false);
        expect(createHash("sha256").update(agent).digest("hex")).toBe(NATIVE_AGENT_SHA256);
      });

      it("documents why the entrypoint keeps root before /image/scripts/start and hands worker commands to exec", () => {
        const { files } = entry();
        const ep = files["opscrew-game-entrypoint.sh"] ?? "";
        expect(ep).toContain('exec "$@"');
        expect(ep).toContain("gosu");
        expect(ep).toContain("SETUID");
        expect(ep).toContain("unset GAMESRV_AGENT_TOKEN");
      });

      if (loader.modLoader === "forge") {
        it("includes Forge's 'Please do not automate' note and Patreon support link", () => {
          const text = rawYaml();
          expect(text).toContain("Please do not automate");
          expect(text).toContain("https://www.patreon.com/LexManos");
        });
      }

      it.skipIf(!sh)(
        "entrypoint passes worker commands straight through keeping GAMESRV_AGENT_TOKEN, and starts game via mods.sh start",
        () => {
          const { files } = entry();
          const root = join(tmp, loader.modLoader);
          const optDir = join(root, "opt", "gamesrv");
          const imgDir = join(root, "image", "scripts");
          const binDir = join(root, "usr", "local", "bin");
          mkdirSync(optDir, { recursive: true });
          mkdirSync(imgDir, { recursive: true });
          mkdirSync(binDir, { recursive: true });

          const posixRoot = root.replaceAll("\\", "/");
          const epPath = join(binDir, "opscrew-game-entrypoint.sh");
          const modsPath = join(optDir, "mods.sh");
          const startPath = join(imgDir, "start");
          writeFileSync(epPath, files["opscrew-game-entrypoint.sh"] ?? "", "utf8");
          writeFileSync(modsPath, files["gamesrv-mods.sh"] ?? "", "utf8");
          writeFileSync(
            startPath,
            [
              "#!/bin/sh",
              // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
              'printf "TOKEN=%s\\n" "${GAMESRV_AGENT_TOKEN-UNSET}"',
              // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
              'printf "MODRINTH=%s\\n" "${MODRINTH_PROJECTS-UNSET}"',
              // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
              'printf "PRE_START=%s\\n" "${PRE_START_SCRIPT-UNSET}"',
              'printf "ARGS=%s\\n" "$*"',
              "",
            ].join("\n"),
            "utf8",
          );
          chmodSync(epPath, 0o755);
          chmodSync(modsPath, 0o755);
          chmodSync(startPath, 0o755);

          // 1. Worker command keeps GAMESRV_AGENT_TOKEN and skips mods.sh.
          const workerRun = spawnSync(
            "sh",
            [epPath, "sh", "-c", 'printf "WORKER_TOKEN=%s" "$GAMESRV_AGENT_TOKEN"'],
            {
              env: {
                ...process.env,
                OPSCREW_GAME_ROOT: posixRoot,
                GAMESRV_AGENT_TOKEN: "worker-test-value",
              },
              encoding: "utf8",
            },
          );
          expect(workerRun.status).toBe(0);
          expect(workerRun.stdout).toBe("WORKER_TOKEN=worker-test-value");

          // 2. Game start unsets GAMESRV_AGENT_TOKEN and itzg mod vars, sets PRE_START_SCRIPT, execs /image/scripts/start.
          const gameRun = spawnSync("sh", [epPath], {
            env: {
              ...process.env,
              OPSCREW_GAME_ROOT: posixRoot,
              GAMESRV_AGENT_TOKEN: "should-not-leak",
              MODRINTH_PROJECTS: "fabric-api",
            },
            encoding: "utf8",
          });
          expect(gameRun.status).toBe(0);
          expect(gameRun.stdout).toContain("TOKEN=UNSET\n");
          expect(gameRun.stdout).toContain("MODRINTH=UNSET\n");
          expect(gameRun.stdout).toContain(`PRE_START=${posixRoot}/opt/gamesrv/mods.sh\n`);

          // 3. Starter mods.sh with no args (PRE_START_SCRIPT) exits 0 cleanly.
          const preStartRun = spawnSync("sh", [modsPath], {
            env: { ...process.env, OPSCREW_GAME_ROOT: posixRoot },
            encoding: "utf8",
          });
          expect(preStartRun.status).toBe(0);
          expect(preStartRun.stdout).toBe("");
        },
      );
    });
  }
});
