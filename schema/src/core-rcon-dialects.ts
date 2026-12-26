/**
 * The games whose players OpsCrew's agent can act on over RCON, by the id of their command set: a
 * copy of `GAME_RCON_DIALECTS` in `packages/plan-schema/src/game-server.ts` of opscrew-hub/opscrew,
 * with each control's descriptor in `catalog/game-controls.yaml`. Written by
 * `pnpm rcon:sync`; never edit it by hand (docs/game-controls.md).
 */
import type { CoreRconDialect } from "./game-consoles";

/** The commit of opscrew-hub/opscrew it was copied from. */
export const CORE_DIALECTS_COMMIT = "d29a20533819cfcb22bf466ff8bd045b66ec6bf4";

export const CORE_RCON_DIALECTS = {
  "arma-reforger": {
    since: "0.2.18",
    protocol: "bercon",
    docker: true,
    nativeGames: ["armar"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick",
        handler: "players.kick",
        params: {
          playerId: {
            type: "integer",
            min: 0,
            max: 2147483647,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
      {
        id: "players.ban",
        handler: "players.ban",
        params: {
          playerId: {
            type: "integer",
            min: 0,
            max: 2147483647,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
          durationSeconds: {
            type: "integer",
            min: 60,
            max: 31536000,
          },
        },
      },
      {
        id: "players.ban-permanent",
        handler: "players.ban-permanent",
        params: {
          playerId: {
            type: "integer",
            min: 0,
            max: 2147483647,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
      {
        id: "bans.list",
        handler: "bans.list",
        params: {
          page: {
            type: "integer",
            min: 1,
            max: 40,
          },
        },
      },
      {
        id: "bans.remove",
        handler: "bans.remove",
        params: {
          identityId: {
            type: "string",
            pattern:
              "^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$",
            maxLength: 36,
          },
          page: {
            type: "integer",
            min: 1,
            max: 40,
          },
        },
      },
    ],
  },
  "minecraft-java": {
    since: "0.2.18",
    protocol: "source",
    docker: true,
    nativeGames: ["mc", "pmc"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-uuid",
        handler: "players.kick",
        params: {
          playerId: {
            type: "string",
            pattern:
              "^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$",
            maxLength: 36,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
      {
        id: "players.ban-permanent-uuid",
        handler: "players.ban-permanent",
        params: {
          playerId: {
            type: "string",
            pattern:
              "^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$",
            maxLength: 36,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
      {
        id: "bans.list-whole",
        handler: "bans.list",
        params: {},
      },
      {
        id: "bans.remove-uuid",
        handler: "bans.remove",
        params: {
          identityId: {
            type: "string",
            pattern:
              "^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$",
            maxLength: 36,
          },
        },
      },
    ],
  },
  quake3: {
    since: "0.2.18",
    protocol: "quake",
    docker: false,
    nativeGames: ["q3"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-slot",
        handler: "players.kick",
        params: {
          playerId: {
            type: "integer",
            min: 0,
            max: 1023,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
    ],
  },
  rtcw: {
    since: "0.2.18",
    protocol: "quake",
    docker: false,
    nativeGames: ["rtcw"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-slot",
        handler: "players.kick",
        params: {
          playerId: {
            type: "integer",
            min: 0,
            max: 1023,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
    ],
  },
  "enemy-territory": {
    since: "0.2.18",
    protocol: "quake",
    docker: false,
    nativeGames: ["etl", "wet"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
    ],
  },
  quake2: {
    since: "0.2.18",
    protocol: "quake",
    docker: false,
    nativeGames: ["q2"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-slot",
        handler: "players.kick",
        params: {
          playerId: {
            type: "integer",
            min: 0,
            max: 1023,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
    ],
  },
  quakeworld: {
    since: "0.2.18",
    protocol: "quakeworld",
    docker: false,
    nativeGames: ["qw"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick",
        handler: "players.kick",
        params: {
          playerId: {
            type: "integer",
            min: 0,
            max: 2147483647,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
    ],
  },
  cod4x: {
    since: "0.2.18",
    protocol: "source",
    docker: true,
    nativeGames: ["cod4"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-slot64",
        handler: "players.kick",
        params: {
          playerId: {
            type: "integer",
            min: 0,
            max: 63,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
      {
        id: "players.ban-slot64",
        handler: "players.ban",
        params: {
          playerId: {
            type: "integer",
            min: 0,
            max: 63,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
          durationSeconds: {
            type: "integer",
            min: 60,
            max: 2592000,
          },
        },
      },
      {
        id: "players.ban-permanent-slot64",
        handler: "players.ban-permanent",
        params: {
          playerId: {
            type: "integer",
            min: 0,
            max: 63,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
      {
        id: "bans.remove-steam3",
        handler: "bans.remove",
        params: {
          identityId: {
            type: "string",
            pattern: "^\\[U:(?:1|3[2-9]):(?:0|[1-9][0-9]{0,9})\\]$",
            maxLength: 20,
          },
        },
      },
    ],
  },
  rust: {
    since: "0.2.18",
    protocol: "webrcon",
    docker: false,
    nativeGames: ["rust"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
    ],
  },
} as const satisfies Record<string, CoreRconDialect>;
