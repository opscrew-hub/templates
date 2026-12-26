import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type CatalogEntry, declaredApp, generate, validateCatalog } from "../../schema/src/index";
import { coreCheck, NEXT_CORE } from "../core-check";
import { readTree } from "../read-tree";
import { AGENT_COMMAND, GAME_ACTIONS, NODE_IMAGE } from "./generate";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The SHA-256 of GameSrv's built game agent (with `GAMESRV_PING_PORT`).
 */
const NATIVE_AGENT_SHA256 = "e64987820fbd2e10490676e196b97106db0cdb130f585d97aa6f76a295530638";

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

/** What the entrypoint needs to give `/data` an owner and go on as that user. */
const CAPABILITIES = ["CHOWN", "SETUID", "SETGID"];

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
const CURSEFORGE_PACK_ID = "game-minecraft-curseforge";
const ALL_NATIVE_MC_IDS = [
  ...LOADERS.map((l) => l.id),
  MODRINTH_PACK_ID,
  CURSEFORGE_PACK_ID,
] as const;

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
    await readTree(ROOT, [
      "catalog.yaml",
      "catalog/game-controls.yaml",
      ...ALL_NATIVE_MC_IDS.map((id) => `templates/${id}`),
    ]),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.problems, null, 2));
  entries = new Map(result.templates.map((entry) => [entry.template.id, entry]));
}, 30_000);

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("native Minecraft loader templates", () => {
  it("shares a byte-identical opscrew-game-entrypoint.sh across the native Minecraft templates", () => {
    const scripts = ALL_NATIVE_MC_IDS.map(
      (id) => entries.get(id)?.files["opscrew-game-entrypoint.sh"],
    );
    expect(scripts[0]).toBeTruthy();
    for (const script of scripts.slice(1)) {
      expect(script).toBe(scripts[0]);
    }
  });

  it("removes a Minecraft server file whose download was cut off, and keeps a whole one", () => {
    if (SH === undefined) throw new Error("POSIX `sh` is required to run the entrypoint.");
    const root = join(tmp, "cut-off");
    const posixRoot = root.replaceAll("\\", "/");
    const jar = (version: string) =>
      join(root, "data/libraries/net/minecraft/server", version, `server-${version}.jar`);
    for (const version of ["1.21.1", "1.21.4"])
      mkdirSync(join(jar(version), ".."), { recursive: true });
    mkdirSync(join(root, "opt/gamesrv"), { recursive: true });
    writeFileSync(join(root, "opt/gamesrv/mods.sh"), "#!/bin/sh\necho started\n", { mode: 0o755 });
    writeFileSync(
      join(root, "entrypoint.sh"),
      entries.get("game-minecraft-forge")?.files["opscrew-game-entrypoint.sh"] ?? "",
    );
    // The start of an archive's first file, and an archive's end record alone: an empty archive.
    writeFileSync(
      jar("1.21.1"),
      Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.alloc(4096, 1)]),
    );
    writeFileSync(jar("1.21.4"), Buffer.concat([Buffer.from("PK\u0005\u0006"), Buffer.alloc(18)]));

    const run = spawnSync(SH, [join(root, "entrypoint.sh")], {
      env: { ...process.env, OPSCREW_GAME_ROOT: posixRoot },
      encoding: "utf8",
    });
    expect(run.stdout).toBe("started\n");
    expect(run.stderr.match(/wasn't downloaded completely/g)).toHaveLength(1);
    expect(existsSync(jar("1.21.1"))).toBe(false);
    expect(existsSync(jar("1.21.4"))).toBe(true);
  });

  it("makes each folder of its own readable to the game's user before it copies a file there", () => {
    for (const id of ALL_NATIVE_MC_IDS) {
      const dockerfile = entries.get(id)?.files.Dockerfile ?? "";
      const made = /install -d -o root -g root -m 0755 (.+)$/m.exec(dockerfile)?.[1]?.split(" ");
      // `COPY --chmod=0644` gives a folder it makes the same mode, and then only root gets in.
      const folders = [...dockerfile.matchAll(/^COPY .*--chmod=0644 \S+ (\S+)\/[^/\s]+$/gm)];
      expect(folders.length, id).toBeGreaterThan(0);
      for (const [, folder] of folders) expect(made, id).toContain(folder);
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
        expect(template.stage).toBe("available");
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
          rcon: { port: 25575, passwordVar: "RCON_PASSWORD", dialect: "minecraft-java" },
        });
        const declaredEnvs = [
          ...(template.settings ?? []).map((s) => s.env),
          ...(template.secrets ?? []).map((s) => s.env),
        ];
        expect(declaredEnvs).not.toContain("RCON_PASSWORD");
      });

      it("lets the entrypoint leave root, and reports G3 + G8 below core 0.2.15, clearing both on 0.2.15", () => {
        const { template, files, sampleInputs } = entry();
        expect(template.app).toEqual({ capAdd: CAPABILITIES });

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
        expect(declaredApp(next.generation.declared).app.capAdd).toEqual(CAPABILITIES);
        expect(declaredApp(next.generation.declared).game).toEqual({
          console: "rcon",
          rcon: { port: 25575, passwordVar: "RCON_PASSWORD", dialect: "minecraft-java" },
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

      it("carries the game agent build byte-for-byte with LF line endings", () => {
        const { files } = entry();
        const agent = files["opscrew-game-agent.mjs"] ?? "";
        expect(agent.includes("\r")).toBe(false);
        expect(createHash("sha256").update(agent).digest("hex")).toBe(NATIVE_AGENT_SHA256);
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
        mkdirSync(join(root, "data"), { recursive: true });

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

describe("native Minecraft Modrinth modpack template", () => {
  const entry = () => {
    const found = entries.get(MODRINTH_PACK_ID);
    if (found === undefined) throw new Error(`${MODRINTH_PACK_ID} missing from validated catalog`);
    return found;
  };

  it("pins the verified itzg/minecraft-server Java 21 OCI index digest, sizes memory and disk for modpacks, and pins STOP_DURATION < core default stop_grace_period", () => {
    const { template } = entry();
    expect(template.stage).toBe("available");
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

    // The catalog has no pattern for a text, so an empty one is written, and the pack's install step
    // refuses it at the start (minecraft-pack.test.ts).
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
      GAMESRV_DATA_DIR: "/data",
      GAMESRV_PING_PORT: "25565",
    });
    expect(generated.generation.variables).not.toHaveProperty("GAMESRV_INSTANCE");
    expect(generated.generation.agentSecrets).toEqual([
      { env: "GAMESRV_AGENT_TOKEN", module: "gamesrv" },
    ]);
  });

  it("publishes 25565/tcp only, keeps RCON internal, is up once the game answers a ping, and clears G3 + G8 on core 0.2.15", () => {
    const { template, files, sampleInputs } = entry();
    expect(template.ports).toEqual([
      { port: 25565, protocol: "tcp", purpose: "Game traffic from players." },
    ]);
    expect(template.app).toEqual({ capAdd: CAPABILITIES });
    expect(template.game).toEqual({
      console: "rcon",
      rcon: { port: 25575, passwordVar: "RCON_PASSWORD", dialect: "minecraft-java" },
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
    // Before 0.2.15 (above) the core takes no start period, so it only checks that the game runs.
    const check = template.healthCheck;
    if (!check || check.kind === "linuxgsm") throw new Error("the template has no command check");
    const { command, startPeriodSeconds } = check;
    expect(command).toBe("mc-monitor status --host 127.0.0.1 --port 25565");
    expect(declaredApp(next.generation.declared).app.healthCheck).toEqual({
      kind: "command",
      command,
      startPeriodSeconds,
    });
    expect(declaredApp(next.generation.declared).app.capAdd).toEqual(CAPABILITIES);
    expect(declaredApp(next.generation.declared).game).toEqual({
      console: "rcon",
      rcon: { port: 25575, passwordVar: "RCON_PASSWORD", dialect: "minecraft-java" },
    });
    expect(coreCheck(next.generation.declared, NEXT_CORE)).toEqual({ ok: true });
  });

  it("declares extensions.gamesrv with docker-native, modFolders, status action, and carries the game agent", () => {
    const { template, files } = entry();
    expect(template.actions).toContain("gamesrv.status");
    // The pack's version is a setting: the dashboard's update would only restart the server.
    expect(template.actions).not.toContain("gamesrv.update");
    expect(template.extensions?.gamesrv).toEqual({
      gameId: "minecraft-modrinth",
      engine: "docker-native",
      linuxgsmCode: null,
      rconSupported: true,
      srvSupported: true,
      a2sQueryProtection: false,
      editableConfigs: ["ops.json", "whitelist.json"],
      modFolders: ["mods"],
      allowedActions: NATIVE_GAME_ACTIONS.filter((action) => action !== "update"),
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

  it("installs the pack first, starts the image with the pack's loader and none of its own downloads, and keeps the agent's token from both", () => {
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
    mkdirSync(join(root, "data"), { recursive: true });
    chmodSync(join(root, "data"), 0o750);
    const secretFiles = ["server.properties", ".rcon-cli.env", ".rcon-cli.yaml"];
    for (const file of secretFiles) {
      writeFileSync(join(root, "data", file), "", "utf8");
      chmodSync(join(root, "data", file), 0o664);
    }
    mkdirSync(join(root, "opt", "opscrew-minecraft"), { recursive: true });
    writeFileSync(join(root, "opt", "opscrew-minecraft", "opscrew-minecraft-pack.mjs"), "", "utf8");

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
        // Stands for the pack's install step: prints what the image reads, or refuses the pack.
        'case "$*" in',
        "*/opscrew-minecraft-pack.mjs)",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        '  printf "pack token=%s home=%s\\n" "${GAMESRV_AGENT_TOKEN-UNSET}" "$HOME" >&2',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        '  [ "${REFUSED-}" != yes ] || exit 1',
        '  printf "FABRIC_LOADER_VERSION=0.16.2\\nFABRIC_LAUNCHER_VERSION=1.1.2\\n"',
        "  exit 0 ;;",
        "esac",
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
        // As the image's own start script sets it.
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'umask "${UMASK:=0002}"',
        `touch "${posixRoot}/data/made-by-image"`,
        // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
        'printf "UMASK=%s\\n" "${UMASK-UNSET}"',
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
        'printf "FORGE_INSTALLER=%s\\n" "${FORGE_INSTALLER-UNSET}"',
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

    // 3. A refused pack, or a step that can't run, ends the start before the image runs.
    const pack = { GAMESRV_MODRINTH_PACK: "example-server-pack" };
    const step = join(root, "opt", "opscrew-minecraft", "opscrew-minecraft-pack.mjs");
    for (const missing of [false, true]) {
      if (missing) rmSync(step);
      const refused = spawnSync(SH, [epPath], {
        env: { ...process.env, ...pack, OPSCREW_GAME_ROOT: posixRoot, REFUSED: "yes" },
        encoding: "utf8",
      });
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe("");
      expect(existsSync(startedMarker)).toBe(false);
    }
    writeFileSync(step, "", "utf8");

    // 4. The image starts with the pack's loader, and without its own mod and pack downloads.
    const unsetRun = spawnSync(SH, [epPath], {
      env: {
        ...process.env,
        OPSCREW_GAME_ROOT: posixRoot,
        ...pack,
        GAMESRV_AGENT_TOKEN: "should-not-leak",
        MODRINTH_MODPACK: "example-server-pack",
        MODRINTH_VERSION: "AbCd1234",
        MODRINTH_MODPACK_VERSION_TYPE: "release",
        MODPACK_PLATFORM: "MODRINTH",
        MOD_PLATFORM: "MODRINTH",
        MODRINTH_PROJECTS: "fabric-api",
        FABRIC_LOADER_VERSION: "0.20.1",
        FABRIC_LAUNCHER: "/data/fabric.jar",
        FORGE_INSTALLER: "/data/forge.jar",
        NEOFORGE_INSTALLER: "/data/neoforge.jar",
      },
      encoding: "utf8",
    });
    expect(unsetRun.status).toBe(0);
    expect(existsSync(startedMarker)).toBe(true);
    expect(unsetRun.stderr).toContain(`pack token=UNSET home=${posixRoot}/data\n`);
    expect(unsetRun.stdout).toContain("TOKEN=UNSET\n");
    expect(unsetRun.stdout).toContain("MODRINTH_MODPACK=UNSET\n");
    expect(unsetRun.stdout).toContain("MODRINTH_VERSION=UNSET\n");
    expect(unsetRun.stdout).toContain("MODRINTH_MODPACK_VERSION_TYPE=UNSET\n");
    expect(unsetRun.stdout).toContain("MODPACK_PLATFORM=UNSET\n");
    expect(unsetRun.stdout).toContain("MOD_PLATFORM=UNSET\n");
    expect(unsetRun.stdout).toContain("MODRINTH_PROJECTS=UNSET\n");
    expect(unsetRun.stdout).toContain("FABRIC_LOADER_VERSION=0.16.2\n");
    expect(unsetRun.stdout).toContain("FABRIC_LAUNCHER_VERSION=1.1.2\n");
    expect(unsetRun.stdout).toContain("FABRIC_LAUNCHER=UNSET\n");
    expect(unsetRun.stdout).toContain("FORGE_INSTALLER=UNSET\n");
    expect(unsetRun.stdout).toContain("NEOFORGE_INSTALLER=UNSET\n");
    expect(unsetRun.stdout).toContain(`PRE_START=${posixRoot}/opt/gamesrv/mods.sh\n`);
    // The agent, another user, can enter the data folder, but the RCON password stays closed to it, in
    // files already there and in new ones. Windows has no such modes.
    expect(unsetRun.stdout).toContain("UMASK=0027\n");
    if (process.platform !== "win32") {
      const mode = (path: string) => statSync(join(root, "data", path)).mode & 0o777;
      expect(mode("")).toBe(0o755);
      for (const file of secretFiles) expect(mode(file), file).toBe(0o660);
      expect(mode("made-by-image")).toBe(0o640);
    }

    // 5. Starter mods.sh with no args (PRE_START_SCRIPT) exits 0 cleanly.
    const preStartRun = spawnSync(SH, [modsPath], {
      env: { ...process.env, OPSCREW_GAME_ROOT: posixRoot },
      encoding: "utf8",
    });
    expect(preStartRun.status).toBe(0);
    expect(preStartRun.stdout).toBe("");
  }, 30_000);
});

describe("native Minecraft CurseForge modpack template", () => {
  const entry = (id: string = CURSEFORGE_PACK_ID) => {
    const found = entries.get(id);
    if (found === undefined) throw new Error(`${id} missing from validated catalog`);
    return found;
  };

  it("is the Modrinth template but for the pack, its key and its texts", () => {
    const { template, files } = entry();
    const modrinth = entry(MODRINTH_PACK_ID);
    for (const part of [
      "stage",
      "category",
      "version",
      "images",
      "workdir",
      "healthCheck",
      "ports",
      "workers",
      "resources",
      "targets",
      "actions",
      "app",
      "game",
    ] as const) {
      expect(template[part], part).toEqual(modrinth.template[part]);
    }
    expect(template.extensions?.gamesrv).toEqual({
      ...(modrinth.template.extensions?.gamesrv as object),
      gameId: "minecraft-curseforge",
    });
    for (const file of [
      "gamesrv-mods.sh",
      "opscrew-game-agent.mjs",
      "opscrew-game-entrypoint.sh",
      "opscrew-minecraft-pack.mjs",
    ]) {
      expect(files[file], file).toBeTruthy();
      expect(files[file], file).toBe(modrinth.files[file]);
    }
    const others = ({ template: { settings } }: CatalogEntry) =>
      (settings ?? [])
        .filter(({ key }) => !/^(modrinth|curseforge)-/.test(key))
        .map(({ label, ...setting }) => setting);
    expect(others(entry())).toEqual(others(modrinth));
  });

  it("asks for the pack's file and the member's own key, and none of itzg's download variables", () => {
    const { template, files, sampleInputs } = entry();
    expect(
      template.secrets?.map(({ env, source, optional }) => ({ env, source, optional })),
    ).toEqual([
      { env: "CURSEFORGE_API_KEY", source: "user", optional: undefined },
      { env: "GAMESRV_AGENT_TOKEN", source: "agent", optional: undefined },
    ]);
    const declared = [...(template.settings ?? []), ...(template.secrets ?? [])].map((s) => s.env);
    for (const env of ["CF_API_KEY", "CF_API_KEY_FILE", "CF_SLUG", "CF_PAGE_URL", "CF_FILE_ID"]) {
      expect(declared).not.toContain(env);
    }

    const { "curseforge-file": _, ...without } = sampleInputs.settings;
    expect(generate(template, files, { settings: without }, { commit: "0".repeat(40) }).ok).toBe(
      false,
    );
    const generated = generate(template, files, sampleInputs, {
      commit: "0".repeat(40),
      coreVersion: NEXT_CORE,
    });
    if (!generated.ok) throw new Error(JSON.stringify(generated.problems));
    expect(generated.generation.blockers).toEqual([]);
    expect(generated.generation.variables).toMatchObject({
      GAMESRV_CURSEFORGE_FILE: sampleInputs.settings["curseforge-file"],
      TYPE: "FABRIC",
      VERSION: "1.21.1",
    });
    expect(generated.generation.variables).not.toHaveProperty("GAMESRV_MODRINTH_PACK");
    expect(coreCheck(generated.generation.declared, NEXT_CORE)).toEqual({ ok: true });
  });

  it("waits when only the owner can go on, but not the first time in a container, and stops at once", () => {
    if (SH === undefined) throw new Error("POSIX `sh` is required to run the entrypoint.");
    const root = join(tmp, "curseforge-wait");
    const put = (path: string, text: string) => {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), text, "utf8");
      chmodSync(join(root, path), 0o755);
    };
    put("entrypoint.sh", entry().files["opscrew-game-entrypoint.sh"] ?? "");
    put("opt/opscrew-minecraft/opscrew-minecraft-pack.mjs", "");
    put("opt/opscrew-game-agent/node", '#!/bin/sh\nexit "$STEP"\n');
    // Stands for the ten minutes. STOP: the server is stopped meanwhile.
    put(
      "bin/sleep",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell parameter expansion
      '#!/bin/sh\necho "sleep $1 key=${CURSEFORGE_API_KEY-UNSET}" >&2\n[ -z "$STOP" ] || { kill -TERM "$PPID"; exec tail -f /dev/null; }\n',
    );
    mkdirSync(join(root, "data"), { recursive: true });
    mkdirSync(join(root, "tmp"), { recursive: true });
    const path = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    const run = (step: number, stop = "") => {
      const { status, stderr } = spawnSync(SH, [join(root, "entrypoint.sh")], {
        env: {
          ...process.env,
          [path]: `${join(root, "bin")}${delimiter}${process.env[path]}`,
          OPSCREW_GAME_ROOT: root.replaceAll("\\", "/"),
          GAMESRV_CURSEFORGE_FILE: "1234567",
          CURSEFORGE_API_KEY: randomUUID(),
          STEP: String(step),
          STOP: stop,
        },
        encoding: "utf8",
        timeout: 20_000,
      });
      return { status, stderr };
    };
    // A failure that may pass by itself never waits.
    expect(run(1)).toEqual({ status: 1, stderr: "" });
    expect(run(1)).toEqual({ status: 1, stderr: "" });

    const first = run(78);
    expect(first.status).toBe(1);
    expect(first.stderr).toContain("or deploy again if the deploy failed");
    expect(first.stderr).not.toContain("sleep");
    const second = run(78);
    expect(second.status).toBe(1);
    expect(second.stderr).toContain("the next try is in 10 minutes");
    expect(second.stderr).toContain("sleep 600 key=UNSET");
    expect(run(78, "yes").status).toBe(143);
  }, 60_000);

  it("gives the key to the pack's install step alone, never to the game, a worker or a log", () => {
    if (SH === undefined) throw new Error("POSIX `sh` is required to run the entrypoint.");
    const { files } = entry();
    const root = join(tmp, "curseforge");
    const posixRoot = root.replaceAll("\\", "/");
    const put = (path: string, text: string) => {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), text, "utf8");
      chmodSync(join(root, path), 0o755);
    };
    const show = (who: string) => `printf "${who}=%s\\n" "$\{CURSEFORGE_API_KEY-UNSET}" >&2`;
    put("entrypoint.sh", files["opscrew-game-entrypoint.sh"] ?? "");
    put("opt/gamesrv/mods.sh", files["gamesrv-mods.sh"] ?? "");
    put("opt/opscrew-minecraft/opscrew-minecraft-pack.mjs", "");
    put("opt/opscrew-game-agent/node", `#!/bin/sh\n${show("node")}\n`);
    put("image/scripts/start", `#!/bin/sh\n${show("image")}\n`);
    mkdirSync(join(root, "data"), { recursive: true });
    const key = randomUUID();
    const run = (...args: string[]) => {
      const done = spawnSync(SH, [join(root, "entrypoint.sh"), ...args], {
        env: {
          ...process.env,
          OPSCREW_GAME_ROOT: posixRoot,
          GAMESRV_CURSEFORGE_FILE: "1234567",
          CURSEFORGE_API_KEY: key,
        },
        encoding: "utf8",
      });
      expect(done.status).toBe(0);
      expect(done.stdout).toBe("");
      return done.stderr;
    };
    expect(run()).toBe(`node=${key}\nimage=UNSET\n`);
    const agent = `${posixRoot}/opt/opscrew-game-agent`;
    expect(run(`${agent}/node`, `${agent}/opscrew-game-agent.mjs`)).toBe("node=UNSET\n");
    expect(run(`${agent}/node`, "-e", "1")).toBe("node=UNSET\n");
  }, 30_000);
});
