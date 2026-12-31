import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import {
  GAME_CONTROLS_CATALOG_FILE,
  GAME_CONTROLS_SCHEMA_VERSION,
  type GameControlDescriptor,
  generate,
  resolveGameControls,
  validateCatalog,
} from "../../schema/src/index";
import { main, renderGame } from "./generate";
import { OverlaySchema } from "./overlay";

const TAG = "v26.6.0";
const DIGEST = `sha256:${"b".repeat(64)}`;
const ENTRYPOINT = '#!/bin/sh\nexec /bin/bash /app/entrypoint.sh "$@"\n';
const AGENT = '#!/usr/bin/env node\nconsole.log("synthetic-agent");\n';

const SHARED_DESCRIPTORS: GameControlDescriptor[] = [
  {
    id: "world.backup-now",
    version: 1,
    label: "Back up world now",
    description: "Create a world backup archive before making changes.",
    inputs: [
      {
        key: "notifyPlayers",
        label: "Notify players",
        type: "boolean",
        required: false,
        default: true,
      },
    ],
    requires: {
      runtimes: ["docker", "linuxgsm"],
      console: ["linuxgsm", "rcon"],
      capabilities: ["world-backup"],
    },
    confirmation: {
      required: true,
      kind: "player-impact",
    },
  },
  {
    id: "players.kick",
    version: 1,
    label: "Kick player",
    description: "Disconnect a player from the live game server.",
    inputs: [
      {
        key: "playerId",
        label: "Player ID",
        type: "integer",
        required: true,
        min: 1,
        max: 10000,
      },
      {
        key: "cooldownSeconds",
        label: "Reconnect cooldown (seconds)",
        type: "integer",
        required: false,
        min: 0,
        max: 3600,
        default: 60,
      },
    ],
    requires: {
      runtimes: ["docker", "linuxgsm"],
      console: ["linuxgsm", "rcon"],
      capabilities: ["roster", "moderation.kick"],
    },
    confirmation: {
      required: true,
      kind: "player-impact",
      prompt: "Disconnect this player from the server?",
      warnActivePlayers: true,
    },
  },
  {
    id: "players.rcon-ban",
    version: 1,
    label: "RCON ban player",
    description: "Ban a player through the game server RCON channel.",
    requires: {
      runtimes: ["docker", "linuxgsm"],
      console: ["linuxgsm", "rcon"],
      capabilities: ["rcon", "moderation.ban"],
    },
    confirmation: {
      required: true,
      kind: "destructive",
      prompt: "Ban this player via RCON?",
      warnActivePlayers: true,
    },
  },
];

function syntheticOverlay(
  shortname: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    shortname,
    summary: `A synthetic dedicated server for ${shortname}.`,
    homepage: "https://game.example.com",
    licence: { id: "LicenseRef-Synthetic-EULA", source: ["terms"] },
    read: "2026-12-20",
    sources: {
      guide: { url: "https://game.example.com/server", says: "Port 7777 over UDP." },
      terms: { url: "https://game.example.com/terms", says: "Synthetic game terms." },
      sizes: {
        url: "https://game.example.com/server",
        says: "Synthetic sizing for testing.",
      },
    },
    ports: [
      { port: 7777, protocol: "udp", purpose: "Game traffic from players.", source: ["guide"] },
    ],
    memoryMb: { minimum: 1024, recommended: 2048, source: ["sizes"] },
    diskGb: { value: 5, source: ["sizes"] },
    downloadGb: { value: 2, source: ["sizes"] },
    saves: { path: "serverfiles/saves", source: ["guide"] },
    editableConfigs: [{ path: "serverfiles/server.cfg", source: ["guide"] }],
    rconSupported: { value: false, source: ["guide"] },
    srvSupported: { value: false, source: ["guide"] },
    a2sQueryProtection: { value: true, source: ["guide"] },
    queryPort: { port: 7777, source: ["guide"] },
    ...extra,
  };
}

describe("LinuxGSM overlay optional gameControls (#45, synthetic only)", () => {
  it("reuses shared descriptors across two synthetic LinuxGSM overlays with safe per-game overrides", () => {
    const first = OverlaySchema.safeParse(
      syntheticOverlay("sga", {
        gameControls: {
          schemaVersion: 1,
          controls: [
            { id: "world.backup-now", version: 1 },
            {
              id: "players.kick",
              version: 1,
              label: "Kick player from SGA",
              inputs: [{ key: "cooldownSeconds", max: 300, default: 30 }],
            },
          ],
          source: ["guide"],
        },
      }),
    );
    expect(first.success).toBe(true);

    const second = OverlaySchema.safeParse(
      syntheticOverlay("sgb", {
        gameControls: {
          schemaVersion: 1,
          controls: [
            {
              id: "world.backup-now",
              version: 1,
              confirmation: {
                required: true,
                kind: "player-impact",
                prompt: "Back up SGB world now?",
              },
            },
          ],
          source: ["guide"],
        },
      }),
    );
    expect(second.success).toBe(true);
    if (!first.success || !second.success) return;

    const firstControls = first.data.gameControls?.controls;
    const secondControls = second.data.gameControls?.controls;
    expect(firstControls).toBeDefined();
    expect(secondControls).toBeDefined();
    if (firstControls === undefined || secondControls === undefined) return;

    const resolvedA = resolveGameControls(SHARED_DESCRIPTORS, firstControls, {
      runtime: "linuxgsm",
      console: "linuxgsm",
      hasRcon: false,
    });
    expect(resolvedA.ok).toBe(true);
    if (resolvedA.ok) {
      expect(resolvedA.controls.map((c) => c.id)).toEqual(["world.backup-now", "players.kick"]);
      expect(resolvedA.controls[1]?.label).toBe("Kick player from SGA");
      const cooldown = resolvedA.controls[1]?.inputs?.find((i) => i.key === "cooldownSeconds");
      expect(cooldown).toMatchObject({ min: 0, max: 300, default: 30 });
    }

    const resolvedB = resolveGameControls(SHARED_DESCRIPTORS, secondControls, {
      runtime: "linuxgsm",
      console: "linuxgsm",
      hasRcon: false,
    });
    expect(resolvedB.ok).toBe(true);
    if (resolvedB.ok) {
      expect(resolvedB.controls.map((c) => c.id)).toEqual(["world.backup-now"]);
      expect(resolvedB.controls[0]?.confirmation.required).toBe(true);
      expect(resolvedB.controls[0]?.confirmation.kind).toBe("player-impact");
    }

    // Render synthetic overlay with shared catalog and verify catalog validation + generation.
    const rendered = renderGame({
      tag: TAG,
      row: {
        shortname: "sga",
        gameservername: "sgaserver",
        gamename: "Synthetic Game A",
        os: "ubuntu-26.04",
      },
      overlay: first.data,
      overlayPath: "overlays/games/sga.yaml",
      image: { digest: DIGEST, platforms: ["linux/amd64"] },
      entrypoint: ENTRYPOINT,
      agent: AGENT,
      sharedGameControls: SHARED_DESCRIPTORS,
    });
    expect(rendered["template.yaml"]).toContain(GAME_CONTROLS_CATALOG_FILE);
    const parsedYaml = parse(rendered["template.yaml"] ?? "") as Record<string, unknown>;
    expect(parsedYaml.gameControls).toEqual({
      schemaVersion: 1,
      controls: [
        { id: "world.backup-now", version: 1 },
        {
          id: "players.kick",
          version: 1,
          label: "Kick player from SGA",
          inputs: [{ key: "cooldownSeconds", max: 300, default: 30 }],
        },
      ],
    });

    const encoder = new TextEncoder();
    const tree = new Map<string, Uint8Array>([
      ["catalog.yaml", encoder.encode("schemaVersion: 1\n")],
      [
        GAME_CONTROLS_CATALOG_FILE,
        encoder.encode(
          stringify({
            schemaVersion: GAME_CONTROLS_SCHEMA_VERSION,
            descriptors: SHARED_DESCRIPTORS,
          }),
        ),
      ],
      ...Object.entries(rendered).map(
        ([name, content]) => [`templates/game-sga/${name}`, encoder.encode(content)] as const,
      ),
    ]);
    const catalog = validateCatalog(tree);
    expect(catalog.ok).toBe(true);
    if (!catalog.ok) return;
    const entry = catalog.templates[0];
    expect(entry).toBeDefined();
    if (entry === undefined) return;
    const gen = generate(entry.template, entry.files, entry.sampleInputs, {
      commit: "abc1234",
      coreVersion: "0.2.15",
    });
    expect(gen.ok).toBe(true);
  });

  it("rejects unsupported schemaVersion, duplicate controls, uncited sources, and executable fields in overlays", () => {
    expect(
      OverlaySchema.safeParse(
        syntheticOverlay("sga", {
          gameControls: {
            schemaVersion: 2,
            controls: [{ id: "world.backup-now", version: 1 }],
            source: ["guide"],
          },
        }),
      ).success,
    ).toBe(false);

    expect(
      OverlaySchema.safeParse(
        syntheticOverlay("sga", {
          gameControls: {
            schemaVersion: 1,
            controls: [
              { id: "world.backup-now", version: 1 },
              { id: "world.backup-now", version: 1 },
            ],
            source: ["guide"],
          },
        }),
      ).success,
    ).toBe(false);

    expect(
      OverlaySchema.safeParse(
        syntheticOverlay("sga", {
          gameControls: {
            schemaVersion: 1,
            controls: [{ id: "world.backup-now", version: 1 }],
            source: ["missing-source"],
          },
        }),
      ).success,
    ).toBe(false);

    expect(
      OverlaySchema.safeParse(
        syntheticOverlay("sga", {
          gameControls: {
            schemaVersion: 1,
            controls: [{ id: "world.backup-now", version: 1, command: "save-all" }],
            source: ["guide"],
          },
        }),
      ).success,
    ).toBe(false);

    expect(
      OverlaySchema.safeParse(
        syntheticOverlay("sga", {
          gameControls: {
            schemaVersion: 1,
            controls: [
              { id: "world.backup-now", version: 1, label: "See https://evil.example.com" },
            ],
            source: ["guide"],
          },
        }),
      ).success,
    ).toBe(false);
  });

  it("fails renderGame fail-closed on unknown descriptor IDs, loosened overrides, version mismatch, or rconSupported: false", () => {
    const renderWith = (overlayData: Record<string, unknown>) =>
      renderGame({
        tag: TAG,
        row: {
          shortname: "sga",
          gameservername: "sgaserver",
          gamename: "Synthetic Game A",
          os: "ubuntu-26.04",
        },
        overlay: OverlaySchema.parse(overlayData),
        overlayPath: "overlays/games/sga.yaml",
        image: { digest: DIGEST, platforms: ["linux/amd64"] },
        entrypoint: ENTRYPOINT,
        agent: AGENT,
        sharedGameControls: SHARED_DESCRIPTORS,
      });

    // Unknown descriptor ID
    expect(() =>
      renderWith(
        syntheticOverlay("sga", {
          gameControls: {
            schemaVersion: 1,
            controls: [{ id: "world.nonexistent", version: 1 }],
            source: ["guide"],
          },
        }),
      ),
    ).toThrow(/unknown control descriptor/);

    // Loosened override (disabling confirmation.required & widening max)
    expect(() =>
      renderWith(
        syntheticOverlay("sga", {
          gameControls: {
            schemaVersion: 1,
            controls: [
              {
                id: "players.kick",
                version: 1,
                confirmation: { required: false },
                inputs: [{ key: "cooldownSeconds", max: 99999 }],
              },
            ],
            source: ["guide"],
          },
        }),
      ),
    ).toThrow(/cannot disable `confirmation\.required`/);

    // Version mismatch
    expect(() =>
      renderWith(
        syntheticOverlay("sga", {
          gameControls: {
            schemaVersion: 1,
            controls: [{ id: "players.kick", version: 2 }],
            source: ["guide"],
          },
        }),
      ),
    ).toThrow(/pins version 2/);

    // Both rconSupported: false and rconSupported: true fail for an RCON-requiring control because
    // rendered LinuxGSM Docker templates emit `game: { console: "linuxgsm" }` (no `game.rcon`),
    // keeping `renderGame` and `validateCatalog` 100% consistent via `gameControlContextFor`.
    for (const rconSupported of [false, true]) {
      expect(() =>
        renderWith(
          syntheticOverlay("sga", {
            rconSupported: { value: rconSupported, source: ["guide"] },
            gameControls: {
              schemaVersion: 1,
              controls: [{ id: "players.rcon-ban", version: 1 }],
              source: ["guide"],
            },
          }),
        ),
      ).toThrow(/requires RCON capability/);
    }

    // Round-trip: a rendered overlay with non-RCON controls passes validateCatalog whether
    // rconSupported is true or false, because `game` is `{ console: "linuxgsm" }`.
    const renderedWithRconFlag = renderWith(
      syntheticOverlay("sga", {
        rconSupported: { value: true, source: ["guide"] },
        gameControls: {
          schemaVersion: 1,
          controls: [{ id: "world.backup-now", version: 1 }],
          source: ["guide"],
        },
      }),
    );
    const encoder = new TextEncoder();
    const roundTripTree = new Map<string, Uint8Array>([
      ["catalog.yaml", encoder.encode("schemaVersion: 1\n")],
      [
        GAME_CONTROLS_CATALOG_FILE,
        encoder.encode(
          stringify({
            schemaVersion: GAME_CONTROLS_SCHEMA_VERSION,
            descriptors: SHARED_DESCRIPTORS,
          }),
        ),
      ],
      ...Object.entries(renderedWithRconFlag).map(
        ([name, content]) => [`templates/game-sga/${name}`, encoder.encode(content)] as const,
      ),
    ]);
    expect(validateCatalog(roundTripTree).ok).toBe(true);
  });

  it("fails games:generate main() closed when catalog/game-controls.yaml is missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "opscrew-game-controls-missing-"));
    try {
      mkdirSync(join(dir, "overlays", "games"), { recursive: true });
      mkdirSync(join(dir, "scripts", "games", "start-steps"), { recursive: true });
      writeFileSync(join(dir, "overlays", "games", "LINUXGSM.md"), "Tag: `v26.6.0`\n");
      writeFileSync(join(dir, "scripts", "games", "opscrew-game-entrypoint.sh"), ENTRYPOINT);
      writeFileSync(join(dir, "scripts", "games", "opscrew-game-agent.mjs"), AGENT);

      const lines: string[] = [];
      const code = await main({ root: dir, print: (line) => lines.push(line) });
      expect(code).toBe(1);
      expect(lines.join("\n")).toContain(`${GAME_CONTROLS_CATALOG_FILE}: is missing`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
