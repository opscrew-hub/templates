import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CatalogEntry, declaredApp, generate, validateCatalog } from "../../schema/src/index";
import { coreCheck, NEXT_CORE } from "../core-check";
import { readTree } from "../read-tree";
import { AGENT_COMMAND, GAME_ACTIONS, NODE_IMAGE } from "./generate";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The SHA-256 of GameSrv's built game agent from `gamesrv` commit
 * `5536a625efa7c6c02c3362b47bb34737a2ac569d` (includes G221a `GAMESRV_PING_PORT`).
 */
const NATIVE_AGENT_SHA256 = "efecbac0c010eccc98ad22919b0a2ab3fff9c56773f727506535b0b160b09fef";

const ITZG_JAVA21_IMAGE = {
  repository: "docker.io/itzg/minecraft-server",
  tag: "2026.12.0-java21",
  digest: "sha256:b3f2444c7103216e6786d4bc4803881263e56a6820e2177db903fd2d7425a456",
};

/**
 * OpsCrew core's default `deploy.drainSeconds` (`packages/plan-schema/src/plan.ts:2592` at commit
 * `164e0de09261ba64929085c9c8694b1d5f33b83f`); `packages/iac-templates/src/runtime/index.ts:362`
 * adds 5 s for Docker's `stop_grace_period` (35 s).
 */
const CORE_DEFAULT_DRAIN_SECONDS = 30;

const NATIVE_GAME_ACTIONS = [...GAME_ACTIONS, "status"] as const;

const LOADERS = [
  {
    id: "game-minecraft-fabric",
    gameId: "minecraft-fabric",
    modLoader: "fabric",
    type: "FABRIC",
    loaderEnv: {
      FABRIC_LOADER_VERSION: "0.20.1",
      FABRIC_LAUNCHER_VERSION: "1.1.2",
    },
  },
  {
    id: "game-minecraft-forge",
    gameId: "minecraft-forge",
    modLoader: "forge",
    type: "FORGE",
    loaderEnv: {
      FORGE_VERSION: "52.1.22",
    },
  },
  {
    id: "game-minecraft-neoforge",
    gameId: "minecraft-neoforge",
    modLoader: "neoforge",
    type: "NEOFORGE",
    loaderEnv: {
      NEOFORGE_VERSION: "21.1.268",
    },
  },
] as const;

const MODRINTH_PACK_ID = "game-minecraft-modrinth";
const ALL_NATIVE_MC_IDS = [...LOADERS.map((l) => l.id), MODRINTH_PACK_ID] as const;

const JAVA21_MC_VERSIONS = [
  "1.20.5",
  "1.20.6",
  "1.21",
  "1.21.1",
  "1.21.2",
  "1.21.3",
  "1.21.4",
  "1.21.5",
  "1.21.6",
  "1.21.7",
  "1.21.8",
  "1.21.9",
  "1.21.10",
  "1.21.11",
] as const;

/** Finds POSIX `sh` on PATH or in Git for Windows' standard locations. */
function findSh(): string | undefined {
  const candidates = [
    "sh",
    ...(process.platform === "win32"
      ? ["C:\\Program Files\\Git\\usr\\bin\\sh.exe", "C:\\Program Files\\Git\\bin\\sh.exe"]
      : []),
  ];
  for (const bin of candidates) {
    if (bin !== "sh" && !existsSync(bin)) continue;
    if (spawnSync(bin, ["-c", "exit 0"], { encoding: "utf8" }).status === 0) return bin;
  }
  return undefined;
}

/** Parses a JVM heap enum entry like `"4G"` into MiB. */
function parseHeapMib(value: string): number {
  const match = /^(\d+)G$/.exec(value);
  if (!match) throw new Error(`Unexpected MEMORY enum value: ${value}`);
  return Number(match[1]) * 1024;
}

const SH = findSh();
let entries: Map<string, CatalogEntry>;
const tmp = mkdtempSync(join(process.env.OPSCREW_TEST_TMP ?? tmpdir(), "opscrew-mc-native-"));

beforeAll(async () => {
  const result = validateCatalog(
    await readTree(ROOT, ["catalog.yaml", ...ALL_NATIVE_MC_IDS.map((id) => `templates/${id}`)]),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  entries = new Map(result.templates.map((entry) => [entry.template.id, entry]));
}, 30_000);

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("native Minecraft loader templates (G221e)", () => {
  it("shares a byte-identical opscrew-game-entrypoint.sh across all four native Minecraft templates", () => {
    const scripts = ALL_NATIVE_MC_IDS.map(
      (id) => entries.get(id)?.files["opscrew-game-entrypoint.sh"],
    );
    expect(scripts[0]).toBeTruthy();
    for (const script of scripts.slice(1)) {
      expect(script).toBe(scripts[0]);
    }
  });

  it("never declares OPSCREW_GAME_ROOT in settings or secrets of any native Minecraft template", () => {
    for (const id of ALL_NATIVE_MC_IDS) {
      const found = entries.get(id);
      if (found === undefined) throw new Error(`${id} missing from validated catalog`);
      const declaredEnvs = [
        ...(found.template.settings ?? []).map((s) => s.env),
        ...(found.template.secrets ?? []).map((s) => s.env),
      ];
      expect(declaredEnvs, id).not.toContain("OPSCREW_GAME_ROOT");
    }
  });

  for (const loader of LOADERS) {
    describe(loader.id, () => {
      const entry = () => {
        const found = entries.get(loader.id);
        if (found === undefined) throw new Error(`${loader.id} missing from validated catalog`);
        return found;
      };
      const rawYaml = () => readFileSync(`${ROOT}/templates/${loader.id}/template.yaml`, "utf8");

      it("pins the verified itzg/minecraft-server Java 21 OCI index digest, memory headroom, and STOP_DURATION < core default stop_grace_period", () => {
        const { template } = entry();
        expect(template.stage).toBe("example");
        expect(template.category).toBe("game");
        expect(template.images.app).toEqual(ITZG_JAVA21_IMAGE);
        expect(template.images.node).toEqual(NODE_IMAGE);
        expect(template.targets).toEqual(["server"]);
        expect(template.resources).toEqual({
          memoryMb: { minimum: 5120, recommended: 6144 },
          diskGb: 10,
        });

        const stopDuration = Number(
          template.settings?.find((s) => s.env === "STOP_DURATION")?.default ?? 0,
        );
        expect(stopDuration).toBeGreaterThan(0);
        expect(stopDuration).toBeLessThan(CORE_DEFAULT_DRAIN_SECONDS + 5);

        const memorySetting = template.settings?.find((s) => s.env === "MEMORY");
        expect(memorySetting).toMatchObject({
          type: "enum",
          values: ["2G", "3G", "4G"],
          default: "4G",
        });
        const maxHeapMib = Math.max(...(memorySetting?.values ?? []).map(parseHeapMib));
        // Maximum allowed JVM heap + ~1 GiB (1024 MiB) JVM/OS headroom must fit inside minimum.
        expect(maxHeapMib + 1024).toBeLessThanOrEqual(template.resources.memoryMb.minimum);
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
        expect(declaredApp(legacy.generation.declared).app.capAdd).toBeUndefined();
        expect(declaredApp(legacy.generation.declared).game).toBeUndefined();
        expect(coreCheck(legacy.generation.declared)).toEqual({ ok: true });

        const next = generate(template, files, sampleInputs, {
          commit: "0".repeat(40),
          coreVersion: NEXT_CORE,
        });
        if (!next.ok) throw new Error(JSON.stringify(next.problems));
        expect(next.generation.blockers).toEqual([]);
        expect(declaredApp(next.generation.declared).app.capAdd).toEqual(["SETUID", "SETGID"]);
        expect(declaredApp(next.generation.declared).game).toEqual({
          console: "rcon",
          rcon: { port: 25575, passwordVar: "RCON_PASSWORD" },
        });
        expect(coreCheck(next.generation.declared, NEXT_CORE)).toEqual({ ok: true });
      });

      it("requires explicit EULA, pins VERSION=1.21.1 and loader versions as enums, and sets GAMESRV_PING_PORT=25565", () => {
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

        const versionSetting = template.settings?.find((s) => s.env === "VERSION");
        expect(versionSetting).toMatchObject({
          type: "enum",
          values: ["1.21.1"],
          default: "1.21.1",
        });

        for (const [env, expected] of Object.entries(loader.loaderEnv)) {
          const setting = template.settings?.find((s) => s.env === env);
          expect(setting).toMatchObject({
            type: "enum",
            values: [expected],
            default: expected,
          });
        }

        const generated = generate(template, files, sampleInputs, { commit: "0".repeat(40) });
        if (!generated.ok) throw new Error(JSON.stringify(generated.problems));
        expect(generated.generation.variables).toMatchObject({
          EULA: "TRUE",
          TYPE: loader.type,
          VERSION: "1.21.1",
          ...loader.loaderEnv,
          MEMORY: "4G",
          LEVEL: "world",
          ENABLE_RCON: "true",
          RCON_PORT: "25575",
          STOP_DURATION: "30",
          SKIP_CHOWN_DATA: "true",
          GAMESRV_DATA_DIR: "/data",
          GAMESRV_PING_PORT: "25565",
        });
        expect(generated.generation.variables).not.toHaveProperty("GAMESRV_INSTANCE");
        expect(generated.generation.agentSecrets).toEqual([
          { env: "GAMESRV_AGENT_TOKEN", module: "gamesrv" },
        ]);
      });

      it("declares extensions.gamesrv with docker-native, modLoader, gameVersion, modFolders, and status action", () => {
        const { template } = entry();
        expect(template.actions).toContain("gamesrv.status");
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
          gameVersion: "1.21.1",
          allowedActions: [...NATIVE_GAME_ACTIONS],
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

      it("documents why the entrypoint keeps root before /image/scripts/start and gates GAMESRV_AGENT_TOKEN on the exact 2-arg agent command", () => {
        const { files } = entry();
        const ep = files["opscrew-game-entrypoint.sh"] ?? "";
        expect(ep).toContain('exec "$@"');
        expect(ep).toContain("/opt/opscrew-game-agent/node");
        expect(ep).toContain("/opt/opscrew-game-agent/opscrew-game-agent.mjs");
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

      it("entrypoint preserves GAMESRV_AGENT_TOKEN only for the exact 2-arg agent invocation, unsets it for node -e, arbitrary commands, and game start, and runs mods.sh start", () => {
        if (SH === undefined) {
          throw new Error(
            "POSIX `sh` is required to run entrypoint and mods.sh shell tests (missing on PATH and Git for Windows).",
          );
        }
        const { files } = entry();
        const root = join(tmp, loader.modLoader);
        const posixRoot = root.replaceAll("\\", "/");
        const optDir = join(root, "opt", "gamesrv");
        const agentDir = join(root, "opt", "opscrew-game-agent");
        const imgDir = join(root, "image", "scripts");
        const binDir = join(root, "usr", "local", "bin");
        mkdirSync(optDir, { recursive: true });
        mkdirSync(agentDir, { recursive: true });
        mkdirSync(imgDir, { recursive: true });
        mkdirSync(binDir, { recursive: true });

        const epPath = join(binDir, "opscrew-game-entrypoint.sh");
        const modsPath = join(optDir, "mods.sh");
        const fakeAgentNode = join(agentDir, "node");
        const startPath = join(imgDir, "start");
        writeFileSync(epPath, files["opscrew-game-entrypoint.sh"] ?? "", "utf8");
        writeFileSync(modsPath, files["gamesrv-mods.sh"] ?? "", "utf8");
        writeFileSync(
          fakeAgentNode,
          [
            "#!/bin/sh",
            // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
            'printf "AGENT_TOKEN=%s ARGS=%s" "${GAMESRV_AGENT_TOKEN-UNSET}" "$*"',
            "",
          ].join("\n"),
          "utf8",
        );
        writeFileSync(
          startPath,
          [
            "#!/bin/sh",
            // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
            'printf "TOKEN=%s\\n" "${GAMESRV_AGENT_TOKEN-UNSET}"',
            // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
            'printf "MODRINTH=%s\\n" "${MODRINTH_PROJECTS-UNSET}"',
            // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
            'printf "PACKWIZ=%s\\n" "${PACKWIZ_URL-UNSET}"',
            // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
            'printf "CF_KEY=%s\\n" "${CF_API_KEY-UNSET}"',
            // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
            'printf "NF_URL=%s\\n" "${NEOFORGE_INSTALLER_URL-UNSET}"',
            // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
            'printf "PRE_START=%s\\n" "${PRE_START_SCRIPT-UNSET}"',
            'printf "ARGS=%s\\n" "$*"',
            "",
          ].join("\n"),
          "utf8",
        );
        chmodSync(epPath, 0o755);
        chmodSync(modsPath, 0o755);
        chmodSync(fakeAgentNode, 0o755);
        chmodSync(startPath, 0o755);

        const agentBin = `${posixRoot}/opt/opscrew-game-agent/node`;
        const agentScript = `${posixRoot}/opt/opscrew-game-agent/opscrew-game-agent.mjs`;

        // 1. Exact 2-arg agent invocation keeps GAMESRV_AGENT_TOKEN and skips mods.sh.
        const agentRun = spawnSync(SH, [epPath, agentBin, agentScript], {
          env: {
            ...process.env,
            OPSCREW_GAME_ROOT: posixRoot,
            GAMESRV_AGENT_TOKEN: "worker-test-value",
          },
          encoding: "utf8",
        });
        expect(agentRun.status).toBe(0);
        expect(agentRun.stdout).toBe(`AGENT_TOKEN=worker-test-value ARGS=${agentScript}`);

        // 2. Same agent node binary with `-e ...` (not the exact agent script) MUST unset token.
        const nodeEvalRun = spawnSync(SH, [epPath, agentBin, "-e", "console.log(1)"], {
          env: {
            ...process.env,
            OPSCREW_GAME_ROOT: posixRoot,
            GAMESRV_AGENT_TOKEN: "should-not-leak-to-node-eval",
          },
          encoding: "utf8",
        });
        expect(nodeEvalRun.status).toBe(0);
        expect(nodeEvalRun.stdout).toBe("AGENT_TOKEN=UNSET ARGS=-e console.log(1)");

        // 3. Arbitrary command override (not the agent binary) unsets GAMESRV_AGENT_TOKEN.
        const overrideRun = spawnSync(
          SH,
          [
            epPath,
            SH,
            "-c",
            // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
            'printf "OVERRIDE_TOKEN=%s" "${GAMESRV_AGENT_TOKEN-UNSET}"',
          ],
          {
            env: {
              ...process.env,
              OPSCREW_GAME_ROOT: posixRoot,
              GAMESRV_AGENT_TOKEN: "should-not-leak-to-override",
            },
            encoding: "utf8",
          },
        );
        expect(overrideRun.status).toBe(0);
        expect(overrideRun.stdout).toBe("OVERRIDE_TOKEN=UNSET");

        // 4. Game start unsets GAMESRV_AGENT_TOKEN and itzg download vars, exports PRE_START_SCRIPT, execs /image/scripts/start.
        const gameRun = spawnSync(SH, [epPath], {
          env: {
            ...process.env,
            OPSCREW_GAME_ROOT: posixRoot,
            GAMESRV_AGENT_TOKEN: "should-not-leak",
            MODRINTH_PROJECTS: "fabric-api",
            PACKWIZ_URL: "https://example.invalid/pack.toml",
            CF_API_KEY: "example-key-placeholder",
            NEOFORGE_INSTALLER_URL: "https://example.invalid/nf.jar",
          },
          encoding: "utf8",
        });
        expect(gameRun.status).toBe(0);
        expect(gameRun.stdout).toContain("TOKEN=UNSET\n");
        expect(gameRun.stdout).toContain("MODRINTH=UNSET\n");
        expect(gameRun.stdout).toContain("PACKWIZ=UNSET\n");
        expect(gameRun.stdout).toContain("CF_KEY=UNSET\n");
        expect(gameRun.stdout).toContain("NF_URL=UNSET\n");
        expect(gameRun.stdout).toContain(`PRE_START=${posixRoot}/opt/gamesrv/mods.sh\n`);

        // 5. Starter mods.sh with no args (PRE_START_SCRIPT) exits 0 cleanly.
        const preStartRun = spawnSync(SH, [modsPath], {
          env: { ...process.env, OPSCREW_GAME_ROOT: posixRoot },
          encoding: "utf8",
        });
        expect(preStartRun.status).toBe(0);
        expect(preStartRun.stdout).toBe("");
      }, 30_000);
    });
  }
});

describe("native Minecraft Modrinth modpack template (G221f)", () => {
  const entry = () => {
    const found = entries.get(MODRINTH_PACK_ID);
    if (found === undefined) throw new Error(`${MODRINTH_PACK_ID} missing from validated catalog`);
    return found;
  };
  const rawYaml = () => readFileSync(`${ROOT}/templates/${MODRINTH_PACK_ID}/template.yaml`, "utf8");

  it("pins the verified itzg/minecraft-server Java 21 OCI index digest, sizes memory and disk for modpacks, and pins STOP_DURATION < core default stop_grace_period", () => {
    const { template } = entry();
    expect(template.stage).toBe("example");
    expect(template.category).toBe("game");
    expect(template.images.app).toEqual(ITZG_JAVA21_IMAGE);
    expect(template.images.node).toEqual(NODE_IMAGE);
    expect(template.targets).toEqual(["server"]);
    expect(template.resources).toEqual({
      memoryMb: { minimum: 6144, recommended: 8192 },
      diskGb: 20,
    });

    const stopDuration = Number(
      template.settings?.find((s) => s.env === "STOP_DURATION")?.default ?? 0,
    );
    expect(stopDuration).toBeGreaterThan(0);
    expect(stopDuration).toBeLessThan(CORE_DEFAULT_DRAIN_SECONDS + 5);

    const memorySetting = template.settings?.find((s) => s.env === "MEMORY");
    expect(memorySetting).toMatchObject({
      type: "enum",
      values: ["4G", "5G"],
      default: "4G",
    });
    const maxHeapMib = Math.max(...(memorySetting?.values ?? []).map(parseHeapMib));
    // Maximum allowed JVM heap + ~1 GiB (1024 MiB) JVM/OS headroom must fit inside minimum.
    expect(maxHeapMib + 1024).toBeLessThanOrEqual(template.resources.memoryMb.minimum);
  });

  it("never allows TYPE=MODRINTH, has no default on TYPE, and never declares itzg's modpack download env vars", () => {
    const { template } = entry();
    const typeSetting = template.settings?.find((s) => s.env === "TYPE");
    expect(typeSetting).toMatchObject({
      type: "enum",
      values: ["FABRIC", "FORGE", "NEOFORGE"],
      required: true,
    });
    expect(typeSetting?.default).toBeUndefined();
    expect(typeSetting?.values).not.toContain("MODRINTH");

    const declaredEnvs = [
      ...(template.settings ?? []).map((s) => s.env),
      ...(template.secrets ?? []).map((s) => s.env),
    ];
    for (const forbidden of [
      "MODRINTH_MODPACK",
      "MODRINTH_VERSION",
      "MODPACK_PLATFORM",
      "MOD_PLATFORM",
      "MODRINTH_PROJECTS",
      "RCON_PASSWORD",
      "OPSCREW_GAME_ROOT",
    ]) {
      expect(declaredEnvs).not.toContain(forbidden);
    }
  });

  it("requires explicit EULA, Modrinth pack, exact pack version, server-type, and minecraft-version with no defaults", () => {
    const { template, files, sampleInputs } = entry();
    const baseSettings = { ...sampleInputs.settings };

    for (const requiredKey of [
      "eula",
      "modrinth-pack",
      "modrinth-version",
      "server-type",
      "minecraft-version",
    ] as const) {
      const missing = { ...baseSettings };
      delete missing[requiredKey];
      const result = generate(template, files, { settings: missing }, { commit: "0".repeat(40) });
      expect(result.ok, `should reject missing ${requiredKey}`).toBe(false);
    }

    // Catalog SettingSchema has no minLength/pattern on `type: string`, so `generate()` emits the
    // empty env var (which starter `mods.sh` still fails closed on via `+x`, and GameSrv rejects).
    for (const [emptyKey, envName] of [
      ["modrinth-pack", "GAMESRV_MODRINTH_PACK"],
      ["modrinth-version", "GAMESRV_MODRINTH_VERSION"],
    ] as const) {
      const empty = { ...baseSettings, [emptyKey]: "" };
      const result = generate(template, files, { settings: empty }, { commit: "0".repeat(40) });
      expect(result.ok, `catalog string setting accepts empty ${emptyKey}`).toBe(true);
      if (result.ok) expect(result.generation.variables[envName]).toBe("");
    }

    const versionSetting = template.settings?.find((s) => s.env === "VERSION");
    expect(versionSetting).toMatchObject({
      type: "enum",
      values: [...JAVA21_MC_VERSIONS],
      required: true,
    });
    expect(versionSetting?.default).toBeUndefined();
    expect(versionSetting?.values).not.toContain("LATEST");

    const generated = generate(template, files, sampleInputs, { commit: "0".repeat(40) });
    if (!generated.ok) throw new Error(JSON.stringify(generated.problems));
    expect(generated.generation.variables).toMatchObject({
      EULA: "TRUE",
      TYPE: "FABRIC",
      VERSION: "1.21.1",
      GAMESRV_MODRINTH_PACK: sampleInputs.settings["modrinth-pack"],
      GAMESRV_MODRINTH_VERSION: sampleInputs.settings["modrinth-version"],
      MEMORY: "4G",
      LEVEL: "world",
      ENABLE_RCON: "true",
      RCON_PORT: "25575",
      STOP_DURATION: "30",
      SKIP_CHOWN_DATA: "true",
      GAMESRV_DATA_DIR: "/data",
      GAMESRV_PING_PORT: "25565",
    });
    expect(generated.generation.variables).not.toHaveProperty("GAMESRV_INSTANCE");
    expect(generated.generation.agentSecrets).toEqual([
      { env: "GAMESRV_AGENT_TOKEN", module: "gamesrv" },
    ]);
  });

  it("publishes 25565/tcp only, keeps RCON internal, uses process healthCheck, and clears G3 + G8 on core 0.2.15", () => {
    const { template, files, sampleInputs } = entry();
    expect(template.ports).toEqual([
      { port: 25565, protocol: "tcp", purpose: "Game traffic from players." },
    ]);
    expect(template.app).toEqual({ capAdd: ["SETUID", "SETGID"] });
    expect(template.game).toEqual({
      console: "rcon",
      rcon: { port: 25575, passwordVar: "RCON_PASSWORD" },
    });

    const legacy = generate(template, files, sampleInputs, { commit: "0".repeat(40) });
    if (!legacy.ok) throw new Error(JSON.stringify(legacy.problems));
    expect(legacy.generation.blockers.map((b) => b.code)).toEqual(["G3", "G8"]);
    expect(declaredApp(legacy.generation.declared).app.healthCheck).toEqual({ kind: "process" });
    expect(coreCheck(legacy.generation.declared)).toEqual({ ok: true });

    const next = generate(template, files, sampleInputs, {
      commit: "0".repeat(40),
      coreVersion: NEXT_CORE,
    });
    if (!next.ok) throw new Error(JSON.stringify(next.problems));
    expect(next.generation.blockers).toEqual([]);
    expect(declaredApp(next.generation.declared).app.healthCheck).toEqual({ kind: "process" });
    expect(declaredApp(next.generation.declared).app.capAdd).toEqual(["SETUID", "SETGID"]);
    expect(declaredApp(next.generation.declared).game).toEqual({
      console: "rcon",
      rcon: { port: 25575, passwordVar: "RCON_PASSWORD" },
    });
    expect(coreCheck(next.generation.declared, NEXT_CORE)).toEqual({ ok: true });
  });

  it("pins all itzg and mc-image-helper doc/script links with exact commits and anchors (no mutable readthedocs.io/en/latest)", () => {
    const text = rawYaml();
    expect(text).not.toContain("readthedocs.io/en/latest");
    expect(text).toContain(
      "https://github.com/itzg/docker-minecraft-server/blob/2ad126f9cd9cabe39ae4c1f8b272b0cc712f9d5b/Dockerfile#L60",
    );
    expect(text).toContain(
      "https://github.com/itzg/mc-image-helper/blob/bbaa9c585cd467cd90f07120408c8db2249efc8c/src/main/java/me/itzg/helpers/modrinth/ModrinthPackInstaller.java#L154-L181",
    );
    expect(text).toContain(
      "https://github.com/itzg/docker-minecraft-server/blob/2ad126f9cd9cabe39ae4c1f8b272b0cc712f9d5b/scripts/start-deployFabric#L27-L30",
    );
    expect(text).toContain(
      "https://github.com/itzg/docker-minecraft-server/blob/2ad126f9cd9cabe39ae4c1f8b272b0cc712f9d5b/scripts/start-deployForge#L19-L20",
    );
    expect(text).toContain(
      "https://github.com/itzg/docker-minecraft-server/blob/2ad126f9cd9cabe39ae4c1f8b272b0cc712f9d5b/scripts/start-deployNeoForge#L13-L14",
    );
    expect(text).toContain(
      "https://github.com/opscrew-hub/gamesrv/blob/7460770087b6a766264951c7d0e9da9709690133/packages/schemas/src/mods.ts#L39-L46",
    );
    expect(text).toContain(
      "https://github.com/opscrew-hub/gamesrv/blob/7460770087b6a766264951c7d0e9da9709690133/packages/schemas/src/mods.test.ts#L161-L163",
    );
    expect(text).toContain(
      "https://github.com/opscrew-hub/gamesrv/blob/7460770087b6a766264951c7d0e9da9709690133/packages/server/src/mods/render.ts#L510-L583",
    );
    expect(text).toContain(
      "https://github.com/opscrew-hub/gamesrv/blob/7460770087b6a766264951c7d0e9da9709690133/packages/schemas/src/gamesrv.ts#L51-L78",
    );
  });

  it("declares extensions.gamesrv with docker-native, modFolders, status action, and carries the G221a game agent", () => {
    const { template, files } = entry();
    expect(template.actions).toContain("gamesrv.status");
    expect(template.extensions?.gamesrv).toEqual({
      gameId: "minecraft-modrinth",
      engine: "docker-native",
      linuxgsmCode: null,
      rconSupported: true,
      srvSupported: true,
      a2sQueryProtection: false,
      editableConfigs: ["ops.json", "whitelist.json"],
      modFolders: ["mods"],
      allowedActions: [...NATIVE_GAME_ACTIONS],
      saveCommand: "save-all flush",
      savePauseCommand: "save-off",
      saveResumeCommand: "save-on",
      broadcastCommand: "say {message}",
    });
    expect(template.workers).toEqual([{ name: "agent", command: AGENT_COMMAND, memoryMb: 128 }]);

    const agent = files["opscrew-game-agent.mjs"] ?? "";
    expect(agent.includes("\r")).toBe(false);
    expect(createHash("sha256").update(agent).digest("hex")).toBe(NATIVE_AGENT_SHA256);
  });

  it("entrypoint and starter mods.sh fail closed when GAMESRV_MODRINTH_PACK is set, unset all itzg Modrinth/modpack/loader vars, and gate GAMESRV_AGENT_TOKEN", () => {
    if (SH === undefined) {
      throw new Error(
        "POSIX `sh` is required to run entrypoint and mods.sh shell tests (missing on PATH and Git for Windows).",
      );
    }
    const { files } = entry();
    const root = join(tmp, "modrinth");
    const posixRoot = root.replaceAll("\\", "/");
    const optDir = join(root, "opt", "gamesrv");
    const agentDir = join(root, "opt", "opscrew-game-agent");
    const imgDir = join(root, "image", "scripts");
    const binDir = join(root, "usr", "local", "bin");
    mkdirSync(optDir, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(imgDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });

    const epPath = join(binDir, "opscrew-game-entrypoint.sh");
    const modsPath = join(optDir, "mods.sh");
    const fakeAgentNode = join(agentDir, "node");
    const startPath = join(imgDir, "start");
    const startedMarker = join(root, "image-start-ran");
    writeFileSync(epPath, files["opscrew-game-entrypoint.sh"] ?? "", "utf8");
    writeFileSync(modsPath, files["gamesrv-mods.sh"] ?? "", "utf8");
    writeFileSync(
      fakeAgentNode,
      [
        "#!/bin/sh",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "AGENT_TOKEN=%s ARGS=%s" "${GAMESRV_AGENT_TOKEN-UNSET}" "$*"',
        "",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      startPath,
      [
        "#!/bin/sh",
        `touch "${posixRoot}/image-start-ran"`,
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "TOKEN=%s\\n" "${GAMESRV_AGENT_TOKEN-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "MODRINTH_MODPACK=%s\\n" "${MODRINTH_MODPACK-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "MODRINTH_VERSION=%s\\n" "${MODRINTH_VERSION-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "MODRINTH_MODPACK_VERSION_TYPE=%s\\n" "${MODRINTH_MODPACK_VERSION_TYPE-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "MODPACK_PLATFORM=%s\\n" "${MODPACK_PLATFORM-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "MOD_PLATFORM=%s\\n" "${MOD_PLATFORM-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "MODRINTH_PROJECTS=%s\\n" "${MODRINTH_PROJECTS-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "FABRIC_LOADER_VERSION=%s\\n" "${FABRIC_LOADER_VERSION-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "FABRIC_LAUNCHER_VERSION=%s\\n" "${FABRIC_LAUNCHER_VERSION-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "FABRIC_LAUNCHER=%s\\n" "${FABRIC_LAUNCHER-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "FORGE_VERSION=%s\\n" "${FORGE_VERSION-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "FORGE_INSTALLER=%s\\n" "${FORGE_INSTALLER-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "NEOFORGE_VERSION=%s\\n" "${NEOFORGE_VERSION-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "NEOFORGE_INSTALLER=%s\\n" "${NEOFORGE_INSTALLER-UNSET}"',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "PRE_START=%s\\n" "${PRE_START_SCRIPT-UNSET}"',
        "",
      ].join("\n"),
      "utf8",
    );
    chmodSync(epPath, 0o755);
    chmodSync(modsPath, 0o755);
    chmodSync(fakeAgentNode, 0o755);
    chmodSync(startPath, 0o755);

    const agentBin = `${posixRoot}/opt/opscrew-game-agent/node`;
    const agentScript = `${posixRoot}/opt/opscrew-game-agent/opscrew-game-agent.mjs`;

    // 1. Exact 2-arg agent invocation keeps GAMESRV_AGENT_TOKEN.
    const agentRun = spawnSync(SH, [epPath, agentBin, agentScript], {
      env: {
        ...process.env,
        OPSCREW_GAME_ROOT: posixRoot,
        GAMESRV_AGENT_TOKEN: "worker-test-value",
      },
      encoding: "utf8",
    });
    expect(agentRun.status).toBe(0);
    expect(agentRun.stdout).toBe(`AGENT_TOKEN=worker-test-value ARGS=${agentScript}`);

    // 2. node -e MUST unset GAMESRV_AGENT_TOKEN.
    const nodeEvalRun = spawnSync(SH, [epPath, agentBin, "-e", "console.log(1)"], {
      env: {
        ...process.env,
        OPSCREW_GAME_ROOT: posixRoot,
        GAMESRV_AGENT_TOKEN: "should-not-leak-to-node-eval",
      },
      encoding: "utf8",
    });
    expect(nodeEvalRun.status).toBe(0);
    expect(nodeEvalRun.stdout).toBe("AGENT_TOKEN=UNSET ARGS=-e console.log(1)");

    // 3. Game start FAILS CLOSED before exec /image/scripts/start whenever either
    //    GAMESRV_MODRINTH_PACK or GAMESRV_MODRINTH_VERSION is set (even if empty!).
    for (const [label, extraEnv] of [
      [
        "both pack and version set",
        { GAMESRV_MODRINTH_PACK: "example-server-pack", GAMESRV_MODRINTH_VERSION: "AbCd1234" },
      ],
      ["empty GAMESRV_MODRINTH_PACK", { GAMESRV_MODRINTH_PACK: "" }],
      ["only GAMESRV_MODRINTH_VERSION set", { GAMESRV_MODRINTH_VERSION: "AbCd1234" }],
    ] as const) {
      const failClosedRun = spawnSync(SH, [epPath], {
        env: {
          ...process.env,
          OPSCREW_GAME_ROOT: posixRoot,
          GAMESRV_AGENT_TOKEN: "should-not-leak",
          ...extraEnv,
        },
        encoding: "utf8",
      });
      expect(failClosedRun.status, label).toBe(1);
      expect(failClosedRun.stderr, label).toContain("refuses to start");
      expect(failClosedRun.stdout, label).toBe("");
      expect(existsSync(startedMarker), label).toBe(false);
    }

    // 4. With GAMESRV_MODRINTH_PACK unset, mods.sh start unsets all itzg mod/pack/loader vars and execs /image/scripts/start.
    const unsetRun = spawnSync(SH, [epPath], {
      env: {
        ...process.env,
        OPSCREW_GAME_ROOT: posixRoot,
        GAMESRV_AGENT_TOKEN: "should-not-leak",
        MODRINTH_MODPACK: "example-server-pack",
        MODRINTH_VERSION: "AbCd1234",
        MODRINTH_MODPACK_VERSION_TYPE: "release",
        MODPACK_PLATFORM: "MODRINTH",
        MOD_PLATFORM: "MODRINTH",
        MODRINTH_PROJECTS: "fabric-api",
        FABRIC_LOADER_VERSION: "0.20.1",
        FABRIC_LAUNCHER_VERSION: "1.1.2",
        FABRIC_LAUNCHER: "/data/fabric.jar",
        FORGE_VERSION: "52.1.22",
        FORGE_INSTALLER: "/data/forge.jar",
        NEOFORGE_VERSION: "21.1.268",
        NEOFORGE_INSTALLER: "/data/neoforge.jar",
      },
      encoding: "utf8",
    });
    expect(unsetRun.status).toBe(0);
    expect(existsSync(startedMarker)).toBe(true);
    expect(unsetRun.stdout).toContain("TOKEN=UNSET\n");
    expect(unsetRun.stdout).toContain("MODRINTH_MODPACK=UNSET\n");
    expect(unsetRun.stdout).toContain("MODRINTH_VERSION=UNSET\n");
    expect(unsetRun.stdout).toContain("MODRINTH_MODPACK_VERSION_TYPE=UNSET\n");
    expect(unsetRun.stdout).toContain("MODPACK_PLATFORM=UNSET\n");
    expect(unsetRun.stdout).toContain("MOD_PLATFORM=UNSET\n");
    expect(unsetRun.stdout).toContain("MODRINTH_PROJECTS=UNSET\n");
    expect(unsetRun.stdout).toContain("FABRIC_LOADER_VERSION=UNSET\n");
    expect(unsetRun.stdout).toContain("FABRIC_LAUNCHER_VERSION=UNSET\n");
    expect(unsetRun.stdout).toContain("FABRIC_LAUNCHER=UNSET\n");
    expect(unsetRun.stdout).toContain("FORGE_VERSION=UNSET\n");
    expect(unsetRun.stdout).toContain("FORGE_INSTALLER=UNSET\n");
    expect(unsetRun.stdout).toContain("NEOFORGE_VERSION=UNSET\n");
    expect(unsetRun.stdout).toContain("NEOFORGE_INSTALLER=UNSET\n");
    expect(unsetRun.stdout).toContain(`PRE_START=${posixRoot}/opt/gamesrv/mods.sh\n`);

    // 5. Starter mods.sh with no args (PRE_START_SCRIPT) exits 0 cleanly.
    const preStartRun = spawnSync(SH, [modsPath], {
      env: { ...process.env, OPSCREW_GAME_ROOT: posixRoot },
      encoding: "utf8",
    });
    expect(preStartRun.status).toBe(0);
    expect(preStartRun.stdout).toBe("");
  }, 30_000);
});
