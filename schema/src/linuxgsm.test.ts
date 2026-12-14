import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  blockers,
  CORE_DEPLOYS,
  coreDeploys,
  DECLARED_FILE,
  generate,
  LINUXGSM_APT_ALLOWLIST,
  TemplateSchema,
  validateCatalog,
} from "./index";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const DIGEST = `sha256:${"0123456789abcdef".repeat(4)}`;
const encode = (text: string) => new TextEncoder().encode(text);

function linuxgsmTemplateRaw(changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "linuxgsm-game-server",
    name: "LinuxGSM Game Server",
    summary: "Universal bare-metal LinuxGSM dedicated game server (148+ games).",
    category: "game",
    stage: "available",
    runtime: "linuxgsm",
    picker: "linuxgsm",
    upstream: {
      homepage: "https://linuxgsm.com",
      source: "https://github.com/GameServerManagers/LinuxGSM",
      licence: "MIT",
    },
    version: "v26.6.0",
    images: {},
    resources: { memoryMb: { minimum: 2048, recommended: 4096 }, diskGb: 25 },
    targets: ["server"],
    actions: ["deploy", "logs", "restore", "destroy"],
    ...changes,
  };
}

describe("TemplateSchema: bare-metal linuxgsm runtime", () => {
  it("accepts runtime: linuxgsm, picker: linuxgsm, empty images, and omitted workdir", () => {
    const parsed = TemplateSchema.safeParse(linuxgsmTemplateRaw());
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.runtime).toBe("linuxgsm");
    expect(parsed.data.picker).toBe("linuxgsm");
    expect(parsed.data.images).toEqual({});
  });

  it("refuses portainer in targets for runtime: linuxgsm", () => {
    const parsed = TemplateSchema.safeParse(
      linuxgsmTemplateRaw({ targets: ["server", "portainer"] }),
    );
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ["targets", 1],
          message: expect.stringMatching(/Portainer/i),
        }),
      ]),
    );
  });

  it("refuses game.console: attach for runtime: linuxgsm", () => {
    const parsed = TemplateSchema.safeParse(linuxgsmTemplateRaw({ game: { console: "attach" } }));
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ["game", "console"],
          message: expect.stringMatching(/Docker containers only/i),
        }),
      ]),
    );
  });

  it("refuses companions, app.capAdd, web, storage, services, workers, and game.rcon.port for runtime: linuxgsm", () => {
    const withCompanions = TemplateSchema.safeParse(
      linuxgsmTemplateRaw({ companions: [{ image: "sidecar", memoryMb: 64 }] }),
    );
    expect(withCompanions.success).toBe(false);
    expect(withCompanions.error?.issues.some((i) => i.path.join(".") === "companions")).toBe(true);

    const withApp = TemplateSchema.safeParse(linuxgsmTemplateRaw({ app: { capAdd: ["CHOWN"] } }));
    expect(withApp.success).toBe(false);
    expect(withApp.error?.issues.some((i) => i.path.join(".") === "app")).toBe(true);

    const withWeb = TemplateSchema.safeParse(
      linuxgsmTemplateRaw({ web: { port: 8080, healthPath: "/health" } }),
    );
    expect(withWeb.success).toBe(false);
    expect(withWeb.error?.issues.some((i) => i.path.join(".") === "web")).toBe(true);

    const withStorage = TemplateSchema.safeParse(
      linuxgsmTemplateRaw({ storage: [{ path: "/srv/gamesrv/data", purpose: "Saves" }] }),
    );
    expect(withStorage.success).toBe(false);
    expect(withStorage.error?.issues.some((i) => i.path.join(".") === "storage")).toBe(true);

    const withServices = TemplateSchema.safeParse(
      linuxgsmTemplateRaw({
        services: [{ kind: "postgres", memoryMb: 256, licence: "PostgreSQL" }],
      }),
    );
    expect(withServices.success).toBe(false);
    expect(withServices.error?.issues.some((i) => i.path.join(".") === "services")).toBe(true);

    const withWorkers = TemplateSchema.safeParse(
      linuxgsmTemplateRaw({ workers: [{ name: "agent", command: "node agent.mjs" }] }),
    );
    expect(withWorkers.success).toBe(false);
    expect(withWorkers.error?.issues.some((i) => i.path.join(".") === "workers")).toBe(true);

    const withGameRcon = TemplateSchema.safeParse(
      linuxgsmTemplateRaw({
        game: { console: "rcon", rcon: { port: 25575, passwordVar: "RCON_PASSWORD" } },
      }),
    );
    expect(withGameRcon.success).toBe(false);
    expect(withGameRcon.error?.issues.some((i) => i.path.join(".") === "game.rcon.port")).toBe(
      true,
    );
  });

  it("refuses picker on Docker templates", () => {
    const parsed = TemplateSchema.safeParse({
      id: "noteboard",
      name: "Noteboard",
      summary: "A small noteboard app.",
      category: "files",
      stage: "available",
      picker: "linuxgsm",
      upstream: {
        homepage: "https://example.com/noteboard",
        source: "https://example.com/noteboard/source",
        licence: "MIT",
      },
      version: "1.0.0",
      images: {
        app: { repository: "docker.io/example/noteboard", tag: "1.0.0", digest: DIGEST },
      },
      workdir: "/srv/noteboard",
      web: { port: 8080, healthPath: "/health" },
      resources: { memoryMb: { minimum: 128, recommended: 256 }, diskGb: 1 },
      targets: ["server"],
      actions: ["deploy"],
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.some((i) => i.path.join(".") === "picker")).toBe(true);
  });
});

describe("CORE_DEPLOYS.linuxgsm and G9 blocker", () => {
  it("sets CORE_DEPLOYS.linuxgsm to 0.2.16 and compares semver numerically", () => {
    expect(CORE_DEPLOYS.linuxgsm).toBe("0.2.16");
    expect(coreDeploys("linuxgsm", undefined)).toBe(false);
    expect(coreDeploys("linuxgsm", "0.2.14")).toBe(false);
    expect(coreDeploys("linuxgsm", "0.2.15")).toBe(false);
    expect(coreDeploys("linuxgsm", "0.2.16")).toBe(true);
    expect(coreDeploys("linuxgsm", "0.2.100")).toBe(true);
    expect(coreDeploys("linuxgsm", "0.10.0")).toBe(true);
    expect(coreDeploys("linuxgsm", "1.0.0")).toBe(true);
  });

  it("emits G9 below 0.2.16 and clears G9 at 0.2.16+", () => {
    const t = TemplateSchema.parse(linuxgsmTemplateRaw());
    expect(blockers(t, {}, {})).toEqual([
      expect.objectContaining({ code: "G9", message: expect.stringContaining("0.2.16") }),
    ]);
    expect(blockers(t, {}, { coreVersion: "0.2.15" }).map((b) => b.code)).toEqual(["G9"]);
    expect(blockers(t, {}, { coreVersion: "0.2.16" })).toEqual([]);
    expect(blockers(t, {}, { coreVersion: "0.2.100" })).toEqual([]);
    expect(blockers(t, {}, { coreVersion: "0.10.0" })).toEqual([]);
  });
});

describe("generate and validateCatalog for bare-metal linuxgsm", () => {
  it("validates a linuxgsm template without Dockerfile and refuses one with a Dockerfile", () => {
    const valid = new Map<string, Uint8Array>([
      ["catalog.yaml", encode("schemaVersion: 1\n")],
      [
        "templates/linuxgsm-game-server/template.yaml",
        encode(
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
        encode(
          [
            "settings: {}",
            "linuxgsm:",
            "  shortname: armar",
            "  appSlug: armar-main",
            "  ports:",
            "    - port: 2001",
            "      protocol: udp",
            "      purpose: Game traffic",
            "",
          ].join("\n"),
        ),
      ],
    ]);

    const ok = validateCatalog(valid);
    expect(ok.ok, JSON.stringify(ok)).toBe(true);

    const withDockerfile = new Map(valid);
    withDockerfile.set("templates/linuxgsm-game-server/files/Dockerfile", encode("FROM scratch\n"));
    const bad = validateCatalog(withDockerfile);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.problems.some((p) => p.message.includes("without Docker"))).toBe(true);
    }
  });

  it("refuses console: attach, SSH port 22, and public ports colliding with rconPort", () => {
    const t = TemplateSchema.parse(linuxgsmTemplateRaw());

    const attach = generate(
      t,
      {},
      {
        settings: {},
        linuxgsm: {
          shortname: "armar",
          console: "attach",
          ports: [{ port: 2001, protocol: "udp", purpose: "Game" }],
        },
      },
      { commit: COMMIT, coreVersion: "0.2.16" },
    );
    expect(attach.ok).toBe(false);

    const ssh = generate(
      t,
      {},
      {
        settings: {},
        linuxgsm: {
          shortname: "armar",
          ports: [{ port: 22, protocol: "tcp", purpose: "Game" }],
        },
      },
      { commit: COMMIT, coreVersion: "0.2.16" },
    );
    expect(ssh.ok).toBe(false);

    const rconCollision = generate(
      t,
      {},
      {
        settings: {},
        linuxgsm: {
          shortname: "mc",
          console: "rcon",
          rconPort: 25575,
          ports: [
            { port: 25565, protocol: "tcp", purpose: "Game" },
            { port: 25575, protocol: "tcp", purpose: "Admin" },
          ],
        },
      },
      { commit: COMMIT, coreVersion: "0.2.16" },
    );
    expect(rconCollision.ok).toBe(false);
  });

  it("generates deterministic output with loopback RCON secret when console is rcon", () => {
    const t = TemplateSchema.parse(linuxgsmTemplateRaw());
    const inputs = {
      settings: {},
      linuxgsm: {
        shortname: "mc",
        appSlug: "mc-survival",
        console: "rcon",
        rconPort: 25575,
        ports: [{ port: 25565, protocol: "tcp", purpose: "Game traffic" }],
      },
    };
    const first = generate(t, {}, inputs, { commit: COMMIT, coreVersion: "0.2.16" });
    const second = generate(t, {}, inputs, { commit: COMMIT, coreVersion: "0.2.16" });
    expect(first.ok).toBe(true);
    expect(first).toEqual(second);
    if (!first.ok) return;
    expect(first.generation.files[DECLARED_FILE]).toContain("runtime: linuxgsm");
    expect(first.generation.generatedSecrets).toEqual(["RCON_PASSWORD"]);
    expect(first.generation.declared.storage).toEqual({
      files: { dir: "/srv/gamesrv/mc-survival" },
    });
    expect(first.generation.declared.game).toEqual({
      runtime: "linuxgsm",
      linuxgsm: { serverScript: "mcserver", memoryMb: 4096 },
      console: "rcon",
      rcon: { port: 25575, passwordVar: "RCON_PASSWORD" },
    });
  });

  it("derives unique per-instance appSlug from agent-server-id and requires appSlug when absent", () => {
    const t = TemplateSchema.parse(
      linuxgsmTemplateRaw({
        settings: [
          {
            key: "agent-server-id",
            label: "Server ID",
            env: "GAMESRV_SERVER_ID",
            type: "string",
            required: false,
          },
        ],
      }),
    );

    const missingBoth = generate(
      t,
      {},
      {
        settings: {},
        linuxgsm: {
          shortname: "armar",
          ports: [{ port: 2001, protocol: "udp", purpose: "Game" }],
        },
      },
      { commit: COMMIT, coreVersion: "0.2.16" },
    );
    expect(missingBoth.ok).toBe(false);
    if (!missingBoth.ok) {
      expect(missingBoth.problems.some((p) => p.path === "linuxgsm.appSlug")).toBe(true);
    }

    const first = generate(
      t,
      {},
      {
        settings: { "agent-server-id": "11111111-2222-4333-8444-555555555555" },
        linuxgsm: {
          shortname: "armar",
          ports: [{ port: 2001, protocol: "udp", purpose: "Game" }],
        },
      },
      { commit: COMMIT, coreVersion: "0.2.16" },
    );
    const second = generate(
      t,
      {},
      {
        settings: { "agent-server-id": "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" },
        linuxgsm: {
          shortname: "armar",
          ports: [{ port: 2002, protocol: "udp", purpose: "Game" }],
        },
      },
      { commit: COMMIT, coreVersion: "0.2.16" },
    );
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.generation.declared.storage).toEqual({
      files: { dir: "/srv/gamesrv/armar-11111111" },
    });
    expect(second.generation.declared.storage).toEqual({
      files: { dir: "/srv/gamesrv/armar-aaaaaaaa" },
    });
  });

  it("honors template.game.console as default and rejects rconPort when console is linuxgsm", () => {
    const tDefaultLinuxgsm = TemplateSchema.parse(
      linuxgsmTemplateRaw({ game: { console: "linuxgsm" } }),
    );
    const strayRconPort = generate(
      tDefaultLinuxgsm,
      {},
      {
        settings: {},
        linuxgsm: {
          shortname: "mc",
          appSlug: "mc-1",
          rconPort: 25575,
          ports: [{ port: 25565, protocol: "tcp", purpose: "Game" }],
        },
      },
      { commit: COMMIT, coreVersion: "0.2.16" },
    );
    expect(strayRconPort.ok).toBe(false);
    if (!strayRconPort.ok) {
      expect(strayRconPort.problems.some((p) => p.path === "linuxgsm.rconPort")).toBe(true);
    }

    const explicitStrayRconPort = generate(
      tDefaultLinuxgsm,
      {},
      {
        settings: {},
        linuxgsm: {
          shortname: "mc",
          appSlug: "mc-1",
          console: "linuxgsm",
          rconPort: 25575,
          ports: [{ port: 25565, protocol: "tcp", purpose: "Game" }],
        },
      },
      { commit: COMMIT, coreVersion: "0.2.16" },
    );
    expect(explicitStrayRconPort.ok).toBe(false);
    if (!explicitStrayRconPort.ok) {
      expect(explicitStrayRconPort.problems).toHaveLength(1);
      expect(explicitStrayRconPort.problems[0]?.path).toBe("linuxgsm.rconPort");
    }

    const tDefaultRcon = TemplateSchema.parse(linuxgsmTemplateRaw());
    tDefaultRcon.game = { console: "rcon" };
    const rconByDefault = generate(
      tDefaultRcon,
      {},
      {
        settings: {},
        linuxgsm: {
          shortname: "mc",
          appSlug: "mc-2",
          rconPort: 25575,
          ports: [{ port: 25565, protocol: "tcp", purpose: "Game" }],
        },
      },
      { commit: COMMIT, coreVersion: "0.2.16" },
    );
    expect(rconByDefault.ok).toBe(true);
    if (!rconByDefault.ok) return;
    expect(rconByDefault.generation.declared.game).toMatchObject({
      console: "rcon",
      rcon: { port: 25575, passwordVar: "RCON_PASSWORD" },
    });
  });

  it("matches Core 0.2.16's exact 30-package aptPackages allowlist and validates aptPackages", () => {
    const coreSchema = JSON.parse(
      readFileSync(
        new URL("../../scripts/__fixtures__/core/0.2.16/declared.schema.json", import.meta.url),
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
    const coreEnum =
      coreSchema.properties.game.properties.linuxgsm.properties.aptPackages.items.enum;
    expect(LINUXGSM_APT_ALLOWLIST).toEqual(coreEnum);
    expect(LINUXGSM_APT_ALLOWLIST).toHaveLength(30);

    const t = TemplateSchema.parse(linuxgsmTemplateRaw());
    const valid = generate(
      t,
      {},
      {
        settings: {},
        linuxgsm: {
          shortname: "armar",
          appSlug: "armar-1",
          aptPackages: ["unzip", "libcurl4t64"],
          ports: [{ port: 2001, protocol: "udp", purpose: "Game" }],
        },
      },
      { commit: COMMIT, coreVersion: "0.2.16" },
    );
    expect(valid.ok).toBe(true);
    if (
      valid.ok &&
      valid.generation.declared.game &&
      "linuxgsm" in valid.generation.declared.game
    ) {
      expect(valid.generation.declared.game.linuxgsm.aptPackages).toEqual(["libcurl4t64", "unzip"]);
      expect(valid.generation.inputsRecorded.linuxgsm?.aptPackages).toEqual([
        "libcurl4t64",
        "unzip",
      ]);
      const permuted = generate(
        t,
        {},
        {
          settings: {},
          linuxgsm: {
            shortname: "armar",
            appSlug: "armar-1",
            aptPackages: ["libcurl4t64", "unzip"],
            ports: [{ port: 2001, protocol: "udp", purpose: "Game" }],
          },
        },
        { commit: COMMIT, coreVersion: "0.2.16" },
      );
      expect(permuted.ok).toBe(true);
      if (permuted.ok) {
        expect(permuted.generation.inputsRecorded).toEqual(valid.generation.inputsRecorded);
        expect(permuted.generation.sha256).toBe(valid.generation.sha256);
      }
    }

    const disallowed = generate(
      t,
      {},
      {
        settings: {},
        linuxgsm: {
          shortname: "armar",
          appSlug: "armar-1",
          aptPackages: ["curl"],
          ports: [{ port: 2001, protocol: "udp", purpose: "Game" }],
        },
      },
      { commit: COMMIT, coreVersion: "0.2.16" },
    );
    expect(disallowed.ok).toBe(false);

    const tooMany = generate(
      t,
      {},
      {
        settings: {},
        linuxgsm: {
          shortname: "armar",
          appSlug: "armar-1",
          aptPackages: LINUXGSM_APT_ALLOWLIST.slice(0, 25),
          ports: [{ port: 2001, protocol: "udp", purpose: "Game" }],
        },
      },
      { commit: COMMIT, coreVersion: "0.2.16" },
    );
    expect(tooMany.ok).toBe(false);
  });
});
