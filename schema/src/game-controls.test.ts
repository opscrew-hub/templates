import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  CORE_091_CONSOLES,
  CORE_091_GAME_CONTROL_ID_PATTERN,
  CORE_091_GAME_CONTROL_LIMITS,
  CORE_091_GAME_CONTROL_PARAM_NAME_PATTERN,
  CORE_091_PARITY_COMMIT,
  CORE_091_RCON_PROTOCOL_CAPABILITIES,
  CORE_091_RUNTIMES,
  TEMPLATES_GAME_CONTROL_EXTRA_LIMITS,
} from "./__fixtures__/core-091-parity";
import {
  CAPABILITY_MIN_CONFIRMATION,
  GAME_CONTROL_CAPABILITIES,
  GAME_CONTROL_CONSOLES,
  GAME_CONTROL_ID_RE,
  GAME_CONTROL_INPUT_KEY_RE,
  GAME_CONTROL_LIMITS,
  GAME_CONTROL_RUNTIMES,
  GAME_CONTROLS_CATALOG_FILE,
  GAME_CONTROLS_SCHEMA_VERSION,
  GameControlCatalogSchema,
  type GameControlDescriptor,
  GameControlDescriptorSchema,
  type GameControlRef,
  GameControlRefSchema,
  gameControlContextFor,
  generate,
  type ResolveGameControlsContext,
  resolveGameControls,
  TemplateGameControlsSchema,
  TemplateSchema,
  validateCatalog,
} from "./index";

const DIGEST = `sha256:${"a".repeat(64)}`;
const DOCKER_RCON_CTX: ResolveGameControlsContext = {
  runtime: "docker",
  console: "rcon",
  hasRcon: true,
};
const LGSM_CTX: ResolveGameControlsContext = {
  runtime: "linuxgsm",
  console: "linuxgsm",
  hasRcon: false,
};

/** Reusable shared descriptors for synthetic tests only (no real game templates). */
const SHARED_DESCRIPTORS: GameControlDescriptor[] = [
  {
    id: "players.kick",
    version: 1,
    label: "Kick player",
    description: "Disconnect a player from the live game server without banning them.",
    inputs: [
      {
        key: "playerId",
        label: "Player ID",
        description: "Numeric slot or server player identifier.",
        type: "integer",
        required: true,
        min: 1,
        max: 100000,
      },
      {
        key: "reasonCode",
        label: "Reason",
        type: "enum",
        required: false,
        values: ["afk", "griefing", "rules", "maintenance"],
        default: "rules",
      },
    ],
    requires: {
      runtimes: ["docker", "linuxgsm"],
      console: ["rcon", "linuxgsm"],
      capabilities: ["roster", "moderation.kick"],
    },
    confirmation: {
      required: true,
      kind: "player-impact",
      prompt: "Disconnect this player from the server now?",
      warnActivePlayers: true,
    },
  },
  {
    id: "players.ban-temp",
    version: 2,
    label: "Temporary ban",
    description: "Temporarily ban a player for a bounded duration in seconds.",
    inputs: [
      {
        key: "playerId",
        label: "Player ID",
        type: "integer",
        required: true,
        min: 1,
        max: 100000,
      },
      {
        key: "durationSeconds",
        label: "Ban duration (seconds)",
        type: "integer",
        required: true,
        min: 60,
        max: 86400,
        default: 600,
      },
      {
        key: "note",
        label: "Audit note",
        type: "string",
        required: false,
        minLength: 2,
        maxLength: 64,
        pattern: "^[A-Za-z0-9 .-]+$",
        default: "Rule violation",
      },
    ],
    requires: {
      runtimes: ["docker", "linuxgsm"],
      console: ["rcon"],
      capabilities: ["rcon", "roster", "moderation.ban"],
    },
    confirmation: {
      required: true,
      kind: "destructive",
      prompt: "Ban this player for the chosen duration?",
      warnActivePlayers: true,
    },
  },
  {
    id: "world.backup-now",
    version: 1,
    label: "Back up world now",
    description: "Back up data: world archive before maintenance.",
    inputs: [
      {
        key: "notifyPlayers",
        label: "Notify players",
        type: "boolean",
        required: false,
        default: true,
      },
      {
        key: "compressionRatio",
        label: "Compression ratio",
        type: "number",
        required: false,
        min: 0.1,
        max: 1.0,
        default: 0.5,
      },
    ],
    requires: {
      runtimes: ["docker", "linuxgsm"],
      capabilities: ["world-backup"],
    },
    confirmation: {
      required: true,
      kind: "player-impact",
    },
  },
  {
    id: "server.status-check",
    version: 1,
    label: "Check server status",
    description: "Read-only status check for the game server.",
    requires: {
      runtimes: ["docker", "linuxgsm"],
      capabilities: ["status"],
    },
    confirmation: {
      required: false,
      kind: "standard",
    },
  },
];

function syntheticDockerGameTemplate(overrides: Record<string, unknown> = {}) {
  return {
    id: "synthetic-rcon-game",
    name: "Synthetic RCON Game",
    summary: "A synthetic Docker game template for testing optional game controls.",
    category: "game",
    stage: "example",
    upstream: {
      homepage: "https://example.com/synthetic-game",
      source: "https://example.com/synthetic-game/source",
      licence: "MIT",
    },
    version: "1.0.0",
    images: {
      app: {
        repository: "docker.io/example/synthetic-game",
        tag: "1.0.0",
        digest: DIGEST,
      },
    },
    workdir: "/data",
    ports: [{ port: 25565, protocol: "tcp", purpose: "Game traffic" }],
    storage: [{ path: "/data/world", purpose: "World data" }],
    resources: {
      memoryMb: { minimum: 1024, recommended: 2048 },
      diskGb: 10,
    },
    targets: ["server"],
    actions: ["deploy", "upgrade", "logs", "restore", "destroy"],
    game: {
      console: "rcon",
      rcon: { port: 25575, passwordVar: "GAME_RCON_PASS" },
    },
    ...overrides,
  };
}

function syntheticLinuxGsmTemplate(overrides: Record<string, unknown> = {}) {
  return {
    id: "synthetic-lgsm-game",
    name: "Synthetic LinuxGSM Game",
    summary: "A synthetic bare-metal LinuxGSM template for testing optional game controls.",
    category: "game",
    stage: "example",
    runtime: "linuxgsm",
    picker: "linuxgsm",
    upstream: {
      homepage: "https://example.com/synthetic-lgsm",
      source: "https://example.com/synthetic-lgsm/source",
      licence: "MIT",
    },
    version: "v26.6.0",
    images: {},
    resources: {
      memoryMb: { minimum: 2048, recommended: 4096 },
      diskGb: 20,
    },
    targets: ["server"],
    actions: ["deploy", "upgrade", "logs", "restore", "destroy"],
    game: {
      console: "linuxgsm",
    },
    ...overrides,
  };
}

function syntheticCatalogTree(
  templateObj: Record<string, unknown>,
  sharedDescriptors: readonly GameControlDescriptor[] = SHARED_DESCRIPTORS,
): Map<string, Uint8Array> {
  const encoder = new TextEncoder();
  const id = String(templateObj.id);
  return new Map<string, Uint8Array>([
    ["catalog.yaml", encoder.encode("schemaVersion: 1\n")],
    [
      GAME_CONTROLS_CATALOG_FILE,
      encoder.encode(
        stringify({
          schemaVersion: GAME_CONTROLS_SCHEMA_VERSION,
          descriptors: sharedDescriptors,
        }),
      ),
    ],
    [`templates/${id}/template.yaml`, encoder.encode(stringify(templateObj))],
    [`templates/${id}/sample-inputs.yaml`, encoder.encode("settings: {}\n")],
    [`templates/${id}/files/Dockerfile`, encoder.encode("FROM {{image:app}}\nWORKDIR /data\n")],
  ]);
}

describe("game-controls schema and resolver (#45)", () => {
  it("validates a reusable versioned descriptor catalog (including empty descriptors list)", () => {
    const empty = GameControlCatalogSchema.safeParse({
      schemaVersion: GAME_CONTROLS_SCHEMA_VERSION,
      descriptors: [],
    });
    expect(empty.success).toBe(true);

    const parsed = GameControlCatalogSchema.safeParse({
      schemaVersion: GAME_CONTROLS_SCHEMA_VERSION,
      descriptors: SHARED_DESCRIPTORS,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.descriptors).toHaveLength(4);
      expect(parsed.data.descriptors[0]?.id).toBe("players.kick");
    }
  });

  it(`matches Core 091 parity constants (commit ${CORE_091_PARITY_COMMIT})`, () => {
    expect(GAME_CONTROL_LIMITS).toEqual({
      ...CORE_091_GAME_CONTROL_LIMITS,
      ...TEMPLATES_GAME_CONTROL_EXTRA_LIMITS,
    });
    expect(GAME_CONTROL_ID_RE.source).toBe(CORE_091_GAME_CONTROL_ID_PATTERN);
    expect(GAME_CONTROL_INPUT_KEY_RE.source).toBe(CORE_091_GAME_CONTROL_PARAM_NAME_PATTERN);
    expect(GAME_CONTROL_RUNTIMES).toEqual(CORE_091_RUNTIMES);
    expect(GAME_CONTROL_CONSOLES).toEqual(CORE_091_CONSOLES);
    expect(GAME_CONTROL_CAPABILITIES.filter((c) => c.startsWith("rcon"))).toEqual([
      "rcon",
      ...CORE_091_RCON_PROTOCOL_CAPABILITIES,
    ]);
    expect(GAME_CONTROL_CAPABILITIES as readonly string[]).not.toContain("rcon.battleye");
  });

  it("derives typed gameControlContextFor purely from runtime and game fields", () => {
    expect(
      gameControlContextFor({
        game: { console: "rcon", rcon: { port: 25575, passwordVar: "RCON_PASS" } },
      }),
    ).toEqual({
      runtime: "docker",
      console: "rcon",
      hasRcon: true,
    });
    expect(gameControlContextFor({ game: { console: "attach" } })).toEqual({
      runtime: "docker",
      console: "attach",
      hasRcon: false,
    });
    expect(gameControlContextFor({ runtime: "linuxgsm", game: { console: "linuxgsm" } })).toEqual({
      runtime: "linuxgsm",
      console: "linuxgsm",
      hasRcon: false,
    });
  });

  it("reuses the same shared descriptors across two synthetic templates with safe per-game overrides", () => {
    const dockerRefs: GameControlRef[] = [
      {
        id: "players.kick",
        version: 1,
        label: "Kick from Synthetic RCON",
        inputs: [
          {
            key: "reasonCode",
            values: ["afk", "rules"],
            default: " afk ",
          },
        ],
      },
      {
        id: "players.ban-temp",
        version: 2,
        confirmation: {
          prompt: "Temporarily ban this player from Synthetic RCON?",
        },
        inputs: [
          {
            key: "durationSeconds",
            min: 300,
            max: 3600,
            default: 900,
          },
          {
            key: "note",
            minLength: 4,
            maxLength: 32,
            default: "Griefing",
          },
        ],
      },
    ];

    const lgsmRefs: GameControlRef[] = [
      {
        id: "players.kick",
        version: 1,
      },
      {
        id: "world.backup-now",
        version: 1,
        confirmation: {
          required: true,
          kind: "player-impact",
          prompt: "Take a snapshot of the live world now?",
          warnActivePlayers: true,
        },
        inputs: [
          {
            key: "compressionRatio",
            min: 0.25,
            max: 0.75,
            default: 0.5,
          },
        ],
      },
    ];

    const dockerTemplate = TemplateSchema.safeParse(
      syntheticDockerGameTemplate({
        gameControls: { schemaVersion: 1, controls: dockerRefs },
      }),
    );
    expect(dockerTemplate.success).toBe(true);

    const lgsmTemplate = TemplateSchema.safeParse(
      syntheticLinuxGsmTemplate({
        gameControls: {
          schemaVersion: 1,
          descriptors: [SHARED_DESCRIPTORS[0], SHARED_DESCRIPTORS[2]],
          controls: lgsmRefs,
        },
      }),
    );
    expect(lgsmTemplate.success).toBe(true);

    const dockerResolved = resolveGameControls(SHARED_DESCRIPTORS, dockerRefs, DOCKER_RCON_CTX);
    expect(dockerResolved.ok).toBe(true);
    if (dockerResolved.ok) {
      expect(dockerResolved.controls.map((c) => c.id)).toEqual([
        "players.kick",
        "players.ban-temp",
      ]);
      expect(dockerResolved.controls[0]?.label).toBe("Kick from Synthetic RCON");
      expect(dockerResolved.controls[0]?.baseLabel).toBe("Kick player");
      const reasonInput = dockerResolved.controls[0]?.inputs?.find((i) => i.key === "reasonCode");
      // Enum override default is trimmed consistently with SafeEnumValueSchema.
      expect(reasonInput).toMatchObject({ type: "enum", values: ["afk", "rules"], default: "afk" });
      const durationInput = dockerResolved.controls[1]?.inputs?.find(
        (i) => i.key === "durationSeconds",
      );
      expect(durationInput).toMatchObject({ type: "integer", min: 300, max: 3600, default: 900 });
    }

    const lgsmResolved = resolveGameControls(SHARED_DESCRIPTORS, lgsmRefs, LGSM_CTX);
    expect(lgsmResolved.ok).toBe(true);
    if (lgsmResolved.ok) {
      expect(lgsmResolved.controls.map((c) => c.id)).toEqual(["players.kick", "world.backup-now"]);
      expect(lgsmResolved.controls[1]?.confirmation).toEqual({
        required: true,
        kind: "player-impact",
        prompt: "Take a snapshot of the live world now?",
        warnActivePlayers: true,
      });
    }
  });

  describe("validateCatalog fail-closed resolution and shadowing checks", () => {
    it("validates and generates a synthetic catalog resolving against catalog/game-controls.yaml", () => {
      const templateObj = syntheticDockerGameTemplate({
        gameControls: {
          schemaVersion: 1,
          controls: [{ id: "players.kick", version: 1 }],
        },
      });
      const catalog = validateCatalog(syntheticCatalogTree(templateObj));
      expect(catalog.ok).toBe(true);
      if (!catalog.ok) return;

      const entry = catalog.templates[0];
      expect(entry).toBeDefined();
      if (entry === undefined) return;
      expect(entry.template.gameControls?.controls?.[0]?.id).toBe("players.kick");
      const gen = generate(entry.template, entry.files, entry.sampleInputs, {
        commit: "abc1234",
        coreVersion: "0.2.15",
      });
      expect(gen.ok).toBe(true);
    });

    it("fails validateCatalog when a template references an unknown descriptor ID", () => {
      const templateObj = syntheticDockerGameTemplate({
        gameControls: {
          schemaVersion: 1,
          controls: [{ id: "players.nonexistent", version: 1 }],
        },
      });
      const catalog = validateCatalog(syntheticCatalogTree(templateObj));
      expect(catalog.ok).toBe(false);
      if (!catalog.ok) {
        expect(
          catalog.problems.some(
            (p) =>
              p.path === "templates/synthetic-rcon-game/template.yaml" &&
              p.message.includes("unknown control descriptor"),
          ),
        ).toBe(true);
      }
    });

    it("fails validateCatalog when a template loosens a shared descriptor override", () => {
      const templateObj = syntheticDockerGameTemplate({
        gameControls: {
          schemaVersion: 1,
          controls: [
            {
              id: "players.ban-temp",
              version: 2,
              confirmation: { required: false },
              inputs: [{ key: "durationSeconds", max: 99999 }],
            },
          ],
        },
      });
      const catalog = validateCatalog(syntheticCatalogTree(templateObj));
      expect(catalog.ok).toBe(false);
      if (!catalog.ok) {
        expect(
          catalog.problems.some((p) =>
            p.message.includes("cannot disable `confirmation.required`"),
          ),
        ).toBe(true);
        expect(catalog.problems.some((p) => p.message.includes("cannot raise max (99999)"))).toBe(
          true,
        );
      }
    });

    it("fails validateCatalog when a local descriptor shadows a shared catalog descriptor", () => {
      const templateObj = syntheticDockerGameTemplate({
        gameControls: {
          schemaVersion: 1,
          descriptors: [SHARED_DESCRIPTORS[0]],
          controls: [{ id: "players.kick", version: 1 }],
        },
      });
      const catalog = validateCatalog(syntheticCatalogTree(templateObj));
      expect(catalog.ok).toBe(false);
      if (!catalog.ok) {
        expect(
          catalog.problems.some(
            (p) =>
              p.path === "templates/synthetic-rcon-game/template.yaml" &&
              p.message.startsWith("gameControls.descriptors[0].id:") &&
              p.message.includes("shadows a shared catalog descriptor"),
          ),
        ).toBe(true);
      }
    });

    it("fails validateCatalog when catalog/game-controls.yaml is missing", () => {
      const templateObj = syntheticDockerGameTemplate({
        gameControls: {
          schemaVersion: 1,
          controls: [{ id: "players.kick", version: 1 }],
        },
      });
      const tree = syntheticCatalogTree(templateObj);
      tree.delete(GAME_CONTROLS_CATALOG_FILE);
      const catalog = validateCatalog(tree);
      expect(catalog.ok).toBe(false);
      if (!catalog.ok) {
        expect(
          catalog.problems.some(
            (p) => p.path === GAME_CONTROLS_CATALOG_FILE && p.message.startsWith("is missing"),
          ),
        ).toBe(true);
      }

      const emptyTree = new Map<string, Uint8Array>([
        ["catalog.yaml", new TextEncoder().encode("schemaVersion: 1\n")],
      ]);
      const strictMissing = validateCatalog(emptyTree, { requireGameControlsCatalog: true });
      expect(strictMissing.ok).toBe(false);
      if (!strictMissing.ok) {
        expect(strictMissing.problems[0]?.path).toBe(GAME_CONTROLS_CATALOG_FILE);
      }
    });

    it("fails validateCatalog when a template without RCON references an RCON-requiring control", () => {
      const attachTemplate = syntheticDockerGameTemplate({
        game: { console: "attach" },
        gameControls: {
          schemaVersion: 1,
          controls: [{ id: "players.ban-temp", version: 2 }],
        },
      });
      const catalog = validateCatalog(syntheticCatalogTree(attachTemplate));
      expect(catalog.ok).toBe(false);
      if (!catalog.ok) {
        expect(catalog.problems.some((p) => p.message.includes("requires RCON capability"))).toBe(
          true,
        );
      }
    });
  });

  describe("versioning, pinning, and uniqueness rejections", () => {
    it.each([0, 2, "1", null, undefined])("rejects unsupported schemaVersion %s", (badVersion) => {
      const catalogRes = GameControlCatalogSchema.safeParse({
        schemaVersion: badVersion,
        descriptors: [SHARED_DESCRIPTORS[0]],
      });
      expect(catalogRes.success).toBe(false);

      const templateRes = TemplateGameControlsSchema.safeParse({
        schemaVersion: badVersion,
        controls: [{ id: "players.kick", version: 1 }],
      });
      expect(templateRes.success).toBe(false);
    });

    it("requires version pin on control references and rejects version mismatch", () => {
      const missingRefVersion = GameControlRefSchema.safeParse({ id: "players.kick" });
      expect(missingRefVersion.success).toBe(false);
      if (!missingRefVersion.success) {
        expect(missingRefVersion.error.issues[0]?.path).toEqual(["version"]);
      }

      const missingVersion = TemplateGameControlsSchema.safeParse({
        schemaVersion: 1,
        controls: [{ id: "players.kick" }],
      });
      expect(missingVersion.success).toBe(false);
      if (!missingVersion.success) {
        expect(missingVersion.error.issues[0]?.path).toEqual(["controls", 0, "version"]);
      }

      const mismatch = resolveGameControls(
        SHARED_DESCRIPTORS,
        [{ id: "players.ban-temp", version: 1 }],
        DOCKER_RCON_CTX,
      );
      expect(mismatch.ok).toBe(false);
      if (!mismatch.ok) {
        expect(mismatch.problems[0]?.path).toBe("controls[0].version");
        expect(mismatch.problems[0]?.message).toContain("pins version 1");
      }
    });

    it("rejects duplicate descriptor IDs in a catalog and in resolveGameControls", () => {
      const dupCatalog = GameControlCatalogSchema.safeParse({
        schemaVersion: 1,
        descriptors: [SHARED_DESCRIPTORS[0], SHARED_DESCRIPTORS[0]],
      });
      expect(dupCatalog.success).toBe(false);

      const firstDescriptor = SHARED_DESCRIPTORS[0];
      expect(firstDescriptor).toBeDefined();
      if (firstDescriptor === undefined) return;
      const dupResolve = resolveGameControls(
        [firstDescriptor, firstDescriptor],
        [{ id: "players.kick", version: 1 }],
        DOCKER_RCON_CTX,
      );
      expect(dupResolve.ok).toBe(false);
      if (!dupResolve.ok) {
        expect(dupResolve.problems[0]?.path).toBe("sharedDescriptors[1].id");
        expect(dupResolve.problems.some((p) => p.message.includes("duplicate descriptor id"))).toBe(
          true,
        );
      }
    });

    it("uses distinct sharedDescriptors[i] vs descriptors[i] paths in resolveGameControls", () => {
      const invalidShared = {
        ...SHARED_DESCRIPTORS[2],
        id: "INVALID_ID",
      } as unknown as GameControlDescriptor;
      const invalidLocal = {
        ...SHARED_DESCRIPTORS[2],
        id: "ALSO_INVALID",
      } as unknown as GameControlDescriptor;

      const res = resolveGameControls([invalidShared], [], DOCKER_RCON_CTX, {
        localDescriptors: [invalidLocal],
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.problems.some((p) => p.path === "sharedDescriptors[0].id")).toBe(true);
        expect(res.problems.some((p) => p.path === "descriptors[0].id")).toBe(true);
      }
    });

    it("rejects duplicate control references", () => {
      const dupTemplate = TemplateGameControlsSchema.safeParse({
        schemaVersion: 1,
        controls: [
          { id: "players.kick", version: 1 },
          { id: "players.kick", version: 1 },
        ],
      });
      expect(dupTemplate.success).toBe(false);

      const dupResolve = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          { id: "players.kick", version: 1 },
          { id: "players.kick", version: 1 },
        ],
        DOCKER_RCON_CTX,
      );
      expect(dupResolve.ok).toBe(false);
      if (!dupResolve.ok) {
        expect(
          dupResolve.problems.some((p) => p.message.includes("duplicate control reference")),
        ).toBe(true);
      }
    });

    it("rejects unknown descriptor IDs during resolution", () => {
      const res = resolveGameControls(
        SHARED_DESCRIPTORS,
        [{ id: "players.unknown", version: 1 }],
        DOCKER_RCON_CTX,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.problems.some((p) => p.message.includes("unknown control descriptor"))).toBe(
          true,
        );
      }
    });

    it("rejects duplicate input keys and empty inputs or capabilities arrays", () => {
      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[0],
          inputs: [
            { key: "slot", label: "Slot A", type: "integer", required: true, min: 1, max: 10 },
            { key: "slot", label: "Slot B", type: "integer", required: true, min: 1, max: 10 },
          ],
        }).success,
      ).toBe(false);

      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          inputs: [],
        }).success,
      ).toBe(false);

      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          requires: { capabilities: [] },
        }).success,
      ).toBe(false);
    });
  });

  describe("security, ReDoS, confirmation invariant, and fail-closed rejections", () => {
    it.each([
      "command",
      "script",
      "shell",
      "exec",
      "url",
      "webhook",
      "secret",
      "password",
      "token",
    ])("rejects unknown/executable field `%s` via strictObject", (field) => {
      const onDescriptor = GameControlDescriptorSchema.safeParse({
        ...SHARED_DESCRIPTORS[2],
        [field]: "echo pwned",
      });
      expect(onDescriptor.success).toBe(false);

      const onRef = TemplateGameControlsSchema.safeParse({
        schemaVersion: 1,
        controls: [{ id: "world.backup-now", version: 1, [field]: "rm -rf /" }],
      });
      expect(onRef.success).toBe(false);
    });

    it.each([
      "See https://evil.example.com/docs",
      "Run http://127.0.0.1:8080/hook",
      "Load ftp://files.example.com/a",
      "Mount smb://nas.local/share",
      "Query ldap://dir.example.com/dc=a",
      "Read file:///etc/passwd",
      "Contact mailto:admin@example.com",
      "javascript:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,hello",
    ])("rejects URLs in descriptions, prompts, and defaults (%s)", (withUrl) => {
      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          description: withUrl,
        }).success,
      ).toBe(false);

      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          confirmation: { required: true, kind: "standard", prompt: withUrl },
        }).success,
      ).toBe(false);

      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          inputs: [
            {
              key: "note",
              label: "Note",
              type: "string",
              required: false,
              maxLength: 64,
              default: withUrl,
            },
          ],
        }).success,
      ).toBe(false);
    });

    it("accepts plain prose with colons like `Back up data: world` without false positive", () => {
      const res = GameControlDescriptorSchema.safeParse({
        ...SHARED_DESCRIPTORS[2],
        description: "Back up data: world files safely.",
      });
      expect(res.success).toBe(true);
    });

    it.each([
      "Kick `whoami`",
      "Kick $(id)",
      ["Kick $", "{USER}"].join(""),
      "stop && rm -rf /",
      "stop || reboot",
      "say hi; shutdown",
      "cat file | sh",
      "#!/bin/sh",
      "<script>alert(1)</script>",
      "line1\nline2",
      "tab\there",
    ])("rejects shell/script syntax and control characters (%s)", (payload) => {
      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          label: payload,
        }).success,
      ).toBe(false);
    });

    it.each(["password", "rconPassword", "apiKey", "authToken", "adminSecret", "dbPass"])(
      "rejects credential-shaped input key `%s`",
      (key) => {
        const res = GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          inputs: [
            {
              key,
              label: "Value",
              type: "string",
              required: true,
              maxLength: 32,
            },
          ],
        });
        expect(res.success).toBe(false);
      },
    );

    it("rejects secret-shaped literals in descriptor text", () => {
      const fakeGhToken = `ghp_${"A1b2C3d4E5".repeat(3)}`;
      const res = GameControlDescriptorSchema.safeParse({
        ...SHARED_DESCRIPTORS[2],
        description: `Use token ${fakeGhToken} here`,
      });
      expect(res.success).toBe(false);
    });

    it("rejects arbitrary capability strings outside the allowlist", () => {
      const res = GameControlDescriptorSchema.safeParse({
        ...SHARED_DESCRIPTORS[2],
        requires: {
          capabilities: ["shell.exec"],
        },
      });
      expect(res.success).toBe(false);
    });

    it.each([
      "^(\\u{41})+$",
      "^\\u{41}*$",
      "^\\p{L}+$",
      "^\\P{L}+$",
      "^(?:abc)+$",
      "^[a-z0-9-]+$",
      // Four choices, all of them short.
      "^(?:\\[U:[0-9]{1,2}:[0-9]{1,10}\\]|STEAM_[0-5]:[01]:[0-9]{1,10})$",
    ])(
      "accepts valid ReDoS-safe Unicode escape and non-capturing regex pattern `%s`",
      (safePattern) => {
        const res = GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          inputs: [
            {
              key: "note",
              label: "Note",
              type: "string",
              required: false,
              maxLength: 32,
              pattern: safePattern,
            },
          ],
        });
        expect(res.success).toBe(true);
      },
    );

    it.each([
      "^(a+)+$",
      "^(a|aa)*$",
      "^([a-z]+)+$",
      "^(\\p{L}+)+$",
      "^(?:\\u{41}+)*$",
      "^\\u{41}+\\p{L}*\\u{42}+\\P{L}+$",
      "^(a?a?)+$",
      "^(?i:abc)$",
      "^(?im-s:abc)$",
      "^(?-i:abc)$",
      "^(?i:a)(?i:b)(?i:c)(?i:d)$",
      "^(?i:a?a?)+$",
      "^(?i:a|aa)*$",
      "^(?:a?){1,128}a{128}$",
      "^a*a*a*a*a*a*a*a*a*a*!$",
      "^[a-z]*[a-z]*[a-z]*[a-z]*$",
      `^${"a?".repeat(100)}a{100}$`,
      `^${"(a|a)".repeat(50)}$`,
      `^${"a{0,40}".repeat(6)}b$`,
      `^${"a{0,9}".repeat(4)}a?b$`,
      "^a?b?c?d*$",
      "^a++$",
      "^(a)\\1$",
      "^(?=a)a$",
      "^(?!a)a$",
      "^(?<=a)a$",
      "^(?<!a)a$",
      `^${"a".repeat(260)}$`,
    ])(
      "deterministically rejects ReDoS / unsafe or cross-runtime regex pattern `%s`",
      (unsafePattern) => {
        const res = GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          inputs: [
            {
              key: "note",
              label: "Note",
              type: "string",
              required: false,
              maxLength: 32,
              pattern: unsafePattern,
            },
          ],
        });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues[0]?.path).toEqual(["inputs", 0, "pattern"]);
        }
      },
    );

    it("rejects inline regex modifiers before RegExp compilation with a consistent cross-runtime message", () => {
      const res = GameControlDescriptorSchema.safeParse({
        ...SHARED_DESCRIPTORS[2],
        inputs: [
          {
            key: "note",
            label: "Note",
            type: "string",
            required: false,
            maxLength: 32,
            pattern: "^(?i:abc)$",
          },
        ],
      });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues[0]?.path).toEqual(["inputs", 0, "pattern"]);
        expect(res.error.issues[0]?.message).toContain("inline regex modifiers");
      }
    });

    it("enforces confirmation invariants: non-standard kind or warnActivePlayers requires confirmation.required: true", () => {
      const destructiveNoConfirm = GameControlDescriptorSchema.safeParse({
        ...SHARED_DESCRIPTORS[3],
        confirmation: { required: false, kind: "destructive" },
      });
      expect(destructiveNoConfirm.success).toBe(false);
      if (!destructiveNoConfirm.success) {
        expect(destructiveNoConfirm.error.issues[0]?.path).toEqual(["confirmation", "required"]);
      }

      const playerImpactNoConfirm = GameControlDescriptorSchema.safeParse({
        ...SHARED_DESCRIPTORS[3],
        confirmation: { required: false, kind: "player-impact" },
      });
      expect(playerImpactNoConfirm.success).toBe(false);

      const warnNoConfirm = GameControlDescriptorSchema.safeParse({
        ...SHARED_DESCRIPTORS[3],
        confirmation: { required: false, kind: "standard", warnActivePlayers: true },
      });
      expect(warnNoConfirm.success).toBe(false);
      if (!warnNoConfirm.success) {
        expect(warnNoConfirm.error.issues[0]?.path).toEqual(["confirmation", "required"]);
      }
    });

    it.each(["moderation", "moderation.ban", "moderation.ban-permanent"] as const)(
      "enforces destructive confirmation minimum for `%s`",
      (capability) => {
        const withPlayerImpact = GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          requires: { capabilities: [capability] },
          confirmation: { required: true, kind: "player-impact" },
        });
        expect(withPlayerImpact.success).toBe(false);
        if (!withPlayerImpact.success) {
          expect(withPlayerImpact.error.issues.map((i) => i.path)).toEqual([
            ["confirmation", "kind"],
          ]);
        }

        const withStandardUnconfirmed = GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          requires: { capabilities: [capability] },
          confirmation: { required: false, kind: "standard" },
        });
        expect(withStandardUnconfirmed.success).toBe(false);
        if (!withStandardUnconfirmed.success) {
          expect(withStandardUnconfirmed.error.issues.map((i) => i.path)).toEqual([
            ["confirmation", "required"],
            ["confirmation", "kind"],
          ]);
        }

        const withDestructiveUnconfirmed = GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          requires: { capabilities: [capability] },
          confirmation: { required: false, kind: "destructive" },
        });
        expect(withDestructiveUnconfirmed.success).toBe(false);
        if (!withDestructiveUnconfirmed.success) {
          expect(withDestructiveUnconfirmed.error.issues.map((i) => i.path)).toEqual([
            ["confirmation", "required"],
          ]);
        }

        const valid = GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          requires: { capabilities: [capability] },
          confirmation: { required: true, kind: "destructive" },
        });
        expect(valid.success).toBe(true);
      },
    );

    it.each(["moderation.kick", "stop", "restart", "game-update", "world-backup"] as const)(
      "enforces player-impact or destructive confirmation minimum for `%s`",
      (capability) => {
        const withStandardConfirmed = GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          requires: { capabilities: [capability] },
          confirmation: { required: true, kind: "standard" },
        });
        expect(withStandardConfirmed.success).toBe(false);
        if (!withStandardConfirmed.success) {
          expect(withStandardConfirmed.error.issues.map((i) => i.path)).toEqual([
            ["confirmation", "kind"],
          ]);
        }

        const withStandardUnconfirmed = GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          requires: { capabilities: [capability] },
          confirmation: { required: false, kind: "standard" },
        });
        expect(withStandardUnconfirmed.success).toBe(false);
        if (!withStandardUnconfirmed.success) {
          expect(withStandardUnconfirmed.error.issues.map((i) => i.path)).toEqual([
            ["confirmation", "required"],
            ["confirmation", "kind"],
          ]);
        }

        const validPlayerImpact = GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          requires: { capabilities: [capability] },
          confirmation: { required: true, kind: "player-impact" },
        });
        expect(validPlayerImpact.success).toBe(true);

        const validDestructive = GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          requires: { capabilities: [capability] },
          confirmation: { required: true, kind: "destructive" },
        });
        expect(validDestructive.success).toBe(true);
      },
    );

    it("classifies every allowlisted capability in CAPABILITY_MIN_CONFIRMATION and enforces its minimum", () => {
      expect(Object.isFrozen(CAPABILITY_MIN_CONFIRMATION)).toBe(true);
      expect(Object.keys(CAPABILITY_MIN_CONFIRMATION).sort()).toEqual(
        [...GAME_CONTROL_CAPABILITIES].sort(),
      );
      for (const capability of GAME_CONTROL_CAPABILITIES) {
        const minKind = CAPABILITY_MIN_CONFIRMATION[capability];
        const atMinimum = GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          requires: { capabilities: [capability] },
          confirmation: { required: minKind !== "standard", kind: minKind },
        });
        expect(atMinimum.success, `expected ${capability} to allow ${minKind}`).toBe(true);

        if (minKind !== "standard") {
          const belowMinimum = GameControlDescriptorSchema.safeParse({
            ...SHARED_DESCRIPTORS[2],
            requires: { capabilities: [capability] },
            confirmation: { required: true, kind: "standard" },
          });
          expect(belowMinimum.success, `expected ${capability} to reject standard`).toBe(false);
        }
      }
    });

    it("enforces the strictest confirmation minimum when mixing capabilities (kick + ban -> destructive)", () => {
      const mixedPlayerImpact = GameControlDescriptorSchema.safeParse({
        ...SHARED_DESCRIPTORS[2],
        requires: { capabilities: ["moderation.kick", "moderation.ban"] },
        confirmation: { required: true, kind: "player-impact" },
      });
      expect(mixedPlayerImpact.success).toBe(false);
      if (!mixedPlayerImpact.success) {
        expect(mixedPlayerImpact.error.issues.map((i) => i.path)).toEqual([
          ["confirmation", "kind"],
        ]);
      }

      const mixedDestructive = GameControlDescriptorSchema.safeParse({
        ...SHARED_DESCRIPTORS[2],
        requires: { capabilities: ["moderation.kick", "moderation.ban"] },
        confirmation: { required: true, kind: "destructive" },
      });
      expect(mixedDestructive.success).toBe(true);
    });

    it("enforces capability-based minimum confirmation on template-local descriptors too", () => {
      const localBanStandard = TemplateGameControlsSchema.safeParse({
        schemaVersion: 1,
        descriptors: [
          {
            ...SHARED_DESCRIPTORS[2],
            id: "players.custom-ban",
            requires: { capabilities: ["moderation.ban"] },
            confirmation: { required: true, kind: "player-impact" },
          },
        ],
      });
      expect(localBanStandard.success).toBe(false);
      if (!localBanStandard.success) {
        expect(localBanStandard.error.issues[0]?.path).toEqual([
          "descriptors",
          0,
          "confirmation",
          "kind",
        ]);
      }
    });

    it("rejects invalid regex patterns and out-of-range bounds or defaults", () => {
      // Unanchored pattern
      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          inputs: [
            {
              key: "note",
              label: "Note",
              type: "string",
              required: false,
              maxLength: 32,
              pattern: "[a-z]+",
            },
          ],
        }).success,
      ).toBe(false);

      // Escaped trailing $
      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          inputs: [
            {
              key: "note",
              label: "Note",
              type: "string",
              required: false,
              maxLength: 32,
              pattern: "^abc\\$",
            },
          ],
        }).success,
      ).toBe(false);

      // Invalid regex syntax
      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          inputs: [
            {
              key: "note",
              label: "Note",
              type: "string",
              required: false,
              maxLength: 32,
              pattern: "^[unclosed$",
            },
          ],
        }).success,
      ).toBe(false);

      // min > max
      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          inputs: [
            { key: "count", label: "Count", type: "integer", required: true, min: 10, max: 5 },
          ],
        }).success,
      ).toBe(false);

      // default out of range
      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          inputs: [
            {
              key: "count",
              label: "Count",
              type: "integer",
              required: true,
              min: 1,
              max: 10,
              default: 11,
            },
          ],
        }).success,
      ).toBe(false);

      // enum default not in values
      expect(
        GameControlDescriptorSchema.safeParse({
          ...SHARED_DESCRIPTORS[2],
          inputs: [
            {
              key: "mode",
              label: "Mode",
              type: "enum",
              required: false,
              values: ["soft", "hard"],
              default: "other",
            },
          ],
        }).success,
      ).toBe(false);
    });
  });

  describe("unsafe override and prerequisite rejections", () => {
    it("rejects widening integer max or lowering min beyond base descriptor", () => {
      const widenMax = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.ban-temp",
            version: 2,
            inputs: [{ key: "durationSeconds", max: 100000 }],
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(widenMax.ok).toBe(false);

      const lowerMin = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.ban-temp",
            version: 2,
            inputs: [{ key: "durationSeconds", min: 10 }],
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(lowerMin.ok).toBe(false);
    });

    it("rejects widening string maxLength, lowering minLength, or replacing an existing pattern", () => {
      const widenStr = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.ban-temp",
            version: 2,
            inputs: [{ key: "note", maxLength: 100 }],
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(widenStr.ok).toBe(false);

      const lowerStrMin = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.ban-temp",
            version: 2,
            inputs: [{ key: "note", minLength: 0 }],
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(lowerStrMin.ok).toBe(false);

      const replacePattern = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.ban-temp",
            version: 2,
            inputs: [{ key: "note", pattern: "^.*$" }],
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(replacePattern.ok).toBe(false);
    });

    it("rejects widening enum values or relaxing required", () => {
      const widenEnum = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.kick",
            version: 1,
            inputs: [{ key: "reasonCode", values: ["afk", "new-unapproved-reason"] }],
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(widenEnum.ok).toBe(false);

      const relaxRequired = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.kick",
            version: 1,
            inputs: [{ key: "playerId", required: false }],
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(relaxRequired.ok).toBe(false);
    });

    it("rejects changing input type or referencing an unknown input key", () => {
      const changeType = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.kick",
            version: 1,
            inputs: [{ key: "playerId", type: "string" }],
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(changeType.ok).toBe(false);

      const unknownKey = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.kick",
            version: 1,
            inputs: [{ key: "nonexistent", max: 5 }],
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(unknownKey.ok).toBe(false);
    });

    it("rejects weakening confirmation.required, confirmation.kind, or warnActivePlayers", () => {
      const dropRequired = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.kick",
            version: 1,
            confirmation: { required: false },
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(dropRequired.ok).toBe(false);

      const downgradeKind = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.ban-temp",
            version: 2,
            confirmation: { kind: "standard" },
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(downgradeKind.ok).toBe(false);

      const dropWarn = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.kick",
            version: 1,
            confirmation: { warnActivePlayers: false },
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(dropWarn.ok).toBe(false);
    });

    it("rejects override that upgrades confirmation kind or warnActivePlayers without setting required: true (defense-in-depth re-parse)", () => {
      // Base server.status-check has required: false, kind: "standard".
      // Upgrading to kind: "destructive" while leaving required: false must fail defense-in-depth re-parse.
      const res = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "server.status-check",
            version: 1,
            confirmation: { kind: "destructive" },
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.problems.some((p) => p.path === "controls[0].confirmation.required")).toBe(true);
      }
    });

    it("rejects tightening bounds when inherited base default falls out of range", () => {
      const res = resolveGameControls(
        SHARED_DESCRIPTORS,
        [
          {
            id: "players.ban-temp",
            version: 2,
            inputs: [{ key: "durationSeconds", max: 300 }],
          },
        ],
        DOCKER_RCON_CTX,
      );
      expect(res.ok).toBe(false);
    });

    it("rejects incompatible runtime, console, or missing RCON context", () => {
      const consoleMismatch = resolveGameControls(
        SHARED_DESCRIPTORS,
        [{ id: "players.ban-temp", version: 2 }],
        LGSM_CTX,
      );
      expect(consoleMismatch.ok).toBe(false);
      if (!consoleMismatch.ok) {
        expect(consoleMismatch.problems.some((p) => p.message.includes("requires console"))).toBe(
          true,
        );
      }

      const attachNoRcon = TemplateSchema.safeParse(
        syntheticDockerGameTemplate({
          game: { console: "attach" },
          gameControls: {
            schemaVersion: 1,
            descriptors: [SHARED_DESCRIPTORS[1]],
            controls: [{ id: "players.ban-temp", version: 2 }],
          },
        }),
      );
      expect(attachNoRcon.success).toBe(false);
      if (!attachNoRcon.success) {
        expect(
          attachNoRcon.error.issues.some((issue) =>
            issue.message.includes("requires RCON capability"),
          ),
        ).toBe(true);
      }
    });

    it("rejects gameControls on non-game templates specifically at path [gameControls]", () => {
      const nonGame = TemplateSchema.safeParse(
        syntheticDockerGameTemplate({
          id: "synthetic-cms-app",
          category: "cms",
          game: undefined,
          ports: undefined,
          web: { port: 8080, healthPath: "/health" },
          gameControls: {
            schemaVersion: 1,
            controls: [{ id: "world.backup-now", version: 1 }],
          },
        }),
      );
      expect(nonGame.success).toBe(false);
      if (!nonGame.success) {
        expect(nonGame.error.issues).toHaveLength(1);
        expect(nonGame.error.issues[0]?.path).toEqual(["gameControls"]);
      }
    });
  });
});
