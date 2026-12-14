import { describe, expect, it } from "vitest";
import {
  blockers,
  CORE_DEPLOYS,
  coreDeploys,
  DECLARED_FILE,
  generate,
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

  it("refuses companions and app.capAdd for runtime: linuxgsm", () => {
    const withCompanions = TemplateSchema.safeParse(
      linuxgsmTemplateRaw({ companions: [{ image: "sidecar", memoryMb: 64 }] }),
    );
    expect(withCompanions.success).toBe(false);
    expect(withCompanions.error?.issues.some((i) => i.path.join(".") === "companions")).toBe(true);

    const withApp = TemplateSchema.safeParse(linuxgsmTemplateRaw({ app: { capAdd: ["CHOWN"] } }));
    expect(withApp.success).toBe(false);
    expect(withApp.error?.issues.some((i) => i.path.join(".") === "app")).toBe(true);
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
    expect(first.generation.declared.game).toEqual({
      runtime: "linuxgsm",
      linuxgsm: { serverScript: "mcserver", memoryMb: 4096 },
      console: "rcon",
      rcon: { port: 25575, passwordVar: "RCON_PASSWORD" },
    });
  });
});
