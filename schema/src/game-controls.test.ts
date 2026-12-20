import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  GAME_CONTROL_CAPABILITIES,
  GAME_CONTROLS_SCHEMA_VERSION,
  GameControlCatalogSchema,
  type GameControlDescriptor,
  GameControlDescriptorSchema,
  type GameControlRef,
  generate,
  resolveGameControls,
  TemplateGameControlsSchema,
  TemplateSchema,
  validateCatalog,
} from "./index";

const DIGEST = `sha256:${"a".repeat(64)}`;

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
    version: 1,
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
    description: "Create a world backup archive before maintenance.",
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

describe("game-controls schema and resolver (#45)", () => {
  it("validates a reusable versioned descriptor catalog", () => {
    const parsed = GameControlCatalogSchema.safeParse({
      schemaVersion: GAME_CONTROLS_SCHEMA_VERSION,
      descriptors: SHARED_DESCRIPTORS,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.descriptors).toHaveLength(3);
      expect(parsed.data.descriptors[0]?.id).toBe("players.kick");
    }
  });

  it("reuses the same shared descriptors across two synthetic templates with safe per-game overrides", () => {
    const dockerRefs: GameControlRef[] = [
      {
        id: "players.kick",
        label: "Kick from Synthetic RCON",
        inputs: [
          {
            key: "reasonCode",
            values: ["afk", "rules"],
            default: "afk",
          },
        ],
      },
      {
        id: "players.ban-temp",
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
      },
      {
        id: "world.backup-now",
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
          descriptors: SHARED_DESCRIPTORS,
          controls: lgsmRefs,
        },
      }),
    );
    expect(lgsmTemplate.success).toBe(true);

    const dockerResolved = resolveGameControls(SHARED_DESCRIPTORS, dockerRefs, {
      runtime: "docker",
      console: "rcon",
    });
    expect(dockerResolved.ok).toBe(true);
    if (dockerResolved.ok) {
      expect(dockerResolved.controls.map((c) => c.id)).toEqual([
        "players.kick",
        "players.ban-temp",
      ]);
      expect(dockerResolved.controls[0]?.label).toBe("Kick from Synthetic RCON");
      const reasonInput = dockerResolved.controls[0]?.inputs?.find((i) => i.key === "reasonCode");
      expect(reasonInput).toMatchObject({ type: "enum", values: ["afk", "rules"], default: "afk" });
      const durationInput = dockerResolved.controls[1]?.inputs?.find(
        (i) => i.key === "durationSeconds",
      );
      expect(durationInput).toMatchObject({ type: "integer", min: 300, max: 3600, default: 900 });
    }

    const lgsmResolved = resolveGameControls(SHARED_DESCRIPTORS, lgsmRefs, {
      runtime: "linuxgsm",
      console: "linuxgsm",
    });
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

  it("validates and generates a synthetic catalog containing a template with gameControls", () => {
    const templateObj = syntheticDockerGameTemplate({
      gameControls: {
        schemaVersion: 1,
        descriptors: [SHARED_DESCRIPTORS[0]],
        controls: [{ id: "players.kick" }],
      },
    });
    const encoder = new TextEncoder();
    const files = new Map<string, Uint8Array>([
      ["catalog.yaml", encoder.encode("schemaVersion: 1\n")],
      ["templates/synthetic-rcon-game/template.yaml", encoder.encode(stringify(templateObj))],
      ["templates/synthetic-rcon-game/sample-inputs.yaml", encoder.encode("settings: {}\n")],
      [
        "templates/synthetic-rcon-game/files/Dockerfile",
        encoder.encode("FROM {{image:app}}\nWORKDIR /data\n"),
      ],
    ]);

    const catalog = validateCatalog(files);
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

  describe("versioning and uniqueness rejections", () => {
    it.each([0, 2, "1", null, undefined])("rejects unsupported schemaVersion %s", (badVersion) => {
      const catalogRes = GameControlCatalogSchema.safeParse({
        schemaVersion: badVersion,
        descriptors: [SHARED_DESCRIPTORS[0]],
      });
      expect(catalogRes.success).toBe(false);

      const templateRes = TemplateGameControlsSchema.safeParse({
        schemaVersion: badVersion,
        controls: [{ id: "players.kick" }],
      });
      expect(templateRes.success).toBe(false);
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
        [{ id: "players.kick" }],
      );
      expect(dupResolve.ok).toBe(false);
      if (!dupResolve.ok) {
        expect(dupResolve.problems.some((p) => p.message.includes("duplicate descriptor id"))).toBe(
          true,
        );
      }
    });

    it("rejects duplicate control references", () => {
      const dupTemplate = TemplateGameControlsSchema.safeParse({
        schemaVersion: 1,
        controls: [{ id: "players.kick" }, { id: "players.kick" }],
      });
      expect(dupTemplate.success).toBe(false);

      const dupResolve = resolveGameControls(SHARED_DESCRIPTORS, [
        { id: "players.kick" },
        { id: "players.kick" },
      ]);
      expect(dupResolve.ok).toBe(false);
      if (!dupResolve.ok) {
        expect(
          dupResolve.problems.some((p) => p.message.includes("duplicate control reference")),
        ).toBe(true);
      }
    });

    it("rejects unknown descriptor IDs during resolution", () => {
      const res = resolveGameControls(SHARED_DESCRIPTORS, [{ id: "players.unknown" }]);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.problems.some((p) => p.message.includes("unknown control descriptor"))).toBe(
          true,
        );
      }
    });

    it("rejects duplicate input keys on a descriptor", () => {
      const res = GameControlDescriptorSchema.safeParse({
        ...SHARED_DESCRIPTORS[0],
        inputs: [
          { key: "slot", label: "Slot A", type: "integer", required: true, min: 1, max: 10 },
          { key: "slot", label: "Slot B", type: "integer", required: true, min: 1, max: 10 },
        ],
      });
      expect(res.success).toBe(false);
    });
  });

  describe("security and fail-closed rejections", () => {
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
        controls: [{ id: "world.backup-now", [field]: "rm -rf /" }],
      });
      expect(onRef.success).toBe(false);
    });

    it.each([
      "See https://evil.example.com/docs",
      "Run http://127.0.0.1:8080/hook",
      "Load ftp://files.example.com/a",
      "Read file:///etc/passwd",
      "javascript:alert(1)",
    ])("rejects URLs in labels, descriptions, prompts, and defaults (%s)", (withUrl) => {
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
      expect(GAME_CONTROL_CAPABILITIES).toContain("rcon.source");
      const res = GameControlDescriptorSchema.safeParse({
        ...SHARED_DESCRIPTORS[2],
        requires: {
          capabilities: ["shell.exec"],
        },
      });
      expect(res.success).toBe(false);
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

  describe("unsafe override rejections", () => {
    it("rejects widening integer max or lowering min beyond base descriptor", () => {
      const widenMax = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.ban-temp",
          inputs: [{ key: "durationSeconds", max: 100000 }],
        },
      ]);
      expect(widenMax.ok).toBe(false);

      const lowerMin = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.ban-temp",
          inputs: [{ key: "durationSeconds", min: 10 }],
        },
      ]);
      expect(lowerMin.ok).toBe(false);
    });

    it("rejects widening string maxLength, lowering minLength, or replacing an existing pattern", () => {
      const widenStr = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.ban-temp",
          inputs: [{ key: "note", maxLength: 100 }],
        },
      ]);
      expect(widenStr.ok).toBe(false);

      const lowerStrMin = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.ban-temp",
          inputs: [{ key: "note", minLength: 0 }],
        },
      ]);
      expect(lowerStrMin.ok).toBe(false);

      const replacePattern = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.ban-temp",
          inputs: [{ key: "note", pattern: "^.*$" }],
        },
      ]);
      expect(replacePattern.ok).toBe(false);
    });

    it("rejects widening enum values or relaxing required", () => {
      const widenEnum = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.kick",
          inputs: [{ key: "reasonCode", values: ["afk", "new-unapproved-reason"] }],
        },
      ]);
      expect(widenEnum.ok).toBe(false);

      const relaxRequired = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.kick",
          inputs: [{ key: "playerId", required: false }],
        },
      ]);
      expect(relaxRequired.ok).toBe(false);
    });

    it("rejects changing input type or referencing an unknown input key", () => {
      const changeType = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.kick",
          inputs: [{ key: "playerId", type: "string" }],
        },
      ]);
      expect(changeType.ok).toBe(false);

      const unknownKey = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.kick",
          inputs: [{ key: "nonexistent", max: 5 }],
        },
      ]);
      expect(unknownKey.ok).toBe(false);
    });

    it("rejects weakening confirmation.required, confirmation.kind, or warnActivePlayers", () => {
      const dropRequired = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.kick",
          confirmation: { required: false },
        },
      ]);
      expect(dropRequired.ok).toBe(false);

      const downgradeKind = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.ban-temp",
          confirmation: { kind: "standard" },
        },
      ]);
      expect(downgradeKind.ok).toBe(false);

      const dropWarn = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.kick",
          confirmation: { warnActivePlayers: false },
        },
      ]);
      expect(dropWarn.ok).toBe(false);
    });

    it("rejects tightening bounds when inherited base default falls out of range", () => {
      // Base durationSeconds has default: 600; tightening max to 300 without updating default fails.
      const res = resolveGameControls(SHARED_DESCRIPTORS, [
        {
          id: "players.ban-temp",
          inputs: [{ key: "durationSeconds", max: 300 }],
        },
      ]);
      expect(res.ok).toBe(false);
    });

    it("rejects incompatible runtime or console context during resolution", () => {
      // players.ban-temp requires console: ["rcon"]
      const res = resolveGameControls(SHARED_DESCRIPTORS, [{ id: "players.ban-temp" }], {
        runtime: "linuxgsm",
        console: "linuxgsm",
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.problems.some((p) => p.message.includes("requires console"))).toBe(true);
      }
    });

    it("rejects gameControls on non-game templates", () => {
      const nonGame = TemplateSchema.safeParse({
        ...syntheticDockerGameTemplate({
          id: "synthetic-cms-app",
          category: "cms",
          game: undefined,
          web: { port: 8080, healthPath: "/health" },
          gameControls: {
            schemaVersion: 1,
            controls: [{ id: "world.backup-now" }],
          },
        }),
      });
      expect(nonGame.success).toBe(false);
    });
  });
});
