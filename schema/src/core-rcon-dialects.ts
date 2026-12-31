/**
 * The games whose players OpsCrew's agent can act on over RCON, by the id of their command set: a
 * copy of `GAME_RCON_DIALECTS` in `packages/plan-schema/src/game-server.ts` of opscrew-hub/opscrew,
 * with each control's descriptor in `catalog/game-controls.yaml`. Written by
 * `pnpm rcon:sync`; never edit it by hand (docs/game-controls.md).
 */
import type { CoreRconDialect } from "./game-consoles";

/** The commit of opscrew-hub/opscrew it was copied from. */
export const CORE_DIALECTS_COMMIT = "dcd800607228ef4b5717bd7261f9e69c4ffe6e83";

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
      {
        id: "players.kick-steam64",
        handler: "players.kick",
        params: {
          playerId: {
            type: "string",
            pattern: "^[0-9]{17}$",
            maxLength: 17,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
      {
        id: "players.ban-permanent-steam64",
        handler: "players.ban-permanent",
        params: {
          playerId: {
            type: "string",
            pattern: "^[0-9]{17}$",
            maxLength: 17,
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
        id: "bans.remove-steam64",
        handler: "bans.remove",
        params: {
          identityId: {
            type: "string",
            pattern: "^[0-9]{17}$",
            maxLength: 17,
          },
        },
      },
    ],
  },
  "source-engine": {
    since: "0.2.18",
    protocol: "source",
    docker: true,
    nativeGames: ["tf2", "css", "csgo", "gmod", "l4d2"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-userid",
        handler: "players.kick",
        params: {
          playerId: {
            type: "integer",
            min: 1,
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
        id: "players.ban-userid",
        handler: "players.ban",
        params: {
          playerId: {
            type: "integer",
            min: 1,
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
        id: "players.ban-permanent-userid",
        handler: "players.ban-permanent",
        params: {
          playerId: {
            type: "integer",
            min: 1,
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
        id: "bans.list-whole",
        handler: "bans.list",
        params: {},
      },
      {
        id: "bans.remove-steamid",
        handler: "bans.remove",
        params: {
          identityId: {
            type: "string",
            pattern: "^(?:\\[U:[0-9]{1,2}:[0-9]{1,10}\\]|STEAM_[0-5]:[01]:[0-9]{1,10})$",
            maxLength: 32,
          },
        },
      },
    ],
  },
  cs2: {
    since: "0.2.18",
    protocol: "source",
    docker: true,
    nativeGames: ["cs2"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-slot65535",
        handler: "players.kick",
        params: {
          playerId: {
            type: "integer",
            min: 0,
            max: 65534,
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
  squad: {
    since: "0.2.18",
    protocol: "source",
    docker: true,
    nativeGames: ["squad", "squad44"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-eos-steam64",
        handler: "players.kick",
        params: {
          playerId: {
            type: "string",
            pattern: "^(?:[0-9a-f]{32}|[0-9]{17})$",
            maxLength: 32,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
      {
        id: "players.ban-permanent-eos-steam64",
        handler: "players.ban-permanent",
        params: {
          playerId: {
            type: "string",
            pattern: "^(?:[0-9a-f]{32}|[0-9]{17})$",
            maxLength: 32,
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
  ark: {
    since: "0.2.18",
    protocol: "source",
    docker: true,
    nativeGames: ["ark"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-steam64",
        handler: "players.kick",
        params: {
          playerId: {
            type: "string",
            pattern: "^[0-9]{17}$",
            maxLength: 17,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
      {
        id: "players.ban-permanent-steam64",
        handler: "players.ban-permanent",
        params: {
          playerId: {
            type: "string",
            pattern: "^[0-9]{17}$",
            maxLength: 17,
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
  sandstorm: {
    since: "0.2.18",
    protocol: "source",
    docker: true,
    nativeGames: ["inss"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-steam64",
        handler: "players.kick",
        params: {
          playerId: {
            type: "string",
            pattern: "^[0-9]{17}$",
            maxLength: 17,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
      {
        id: "players.ban-permanent-steam64",
        handler: "players.ban-permanent",
        params: {
          playerId: {
            type: "string",
            pattern: "^[0-9]{17}$",
            maxLength: 17,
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
        id: "bans.remove-steam64",
        handler: "bans.remove",
        params: {
          identityId: {
            type: "string",
            pattern: "^[0-9]{17}$",
            maxLength: 17,
          },
        },
      },
    ],
  },
  factorio: {
    since: "0.2.18",
    protocol: "source",
    docker: true,
    nativeGames: ["fctr"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-hash",
        handler: "players.kick",
        params: {
          playerId: {
            type: "string",
            pattern: "^[0-9a-f]{32}$",
            maxLength: 32,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
      {
        id: "players.ban-permanent-hash",
        handler: "players.ban-permanent",
        params: {
          playerId: {
            type: "string",
            pattern: "^[0-9a-f]{32}$",
            maxLength: 32,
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
        id: "bans.remove-hash",
        handler: "bans.remove",
        params: {
          identityId: {
            type: "string",
            pattern: "^[0-9a-f]{32}$",
            maxLength: 32,
          },
        },
      },
    ],
  },
  zomboid: {
    since: "0.2.18",
    protocol: "source",
    docker: true,
    nativeGames: ["pz"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-hash",
        handler: "players.kick",
        params: {
          playerId: {
            type: "string",
            pattern: "^[0-9a-f]{32}$",
            maxLength: 32,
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
  goldsrc: {
    since: "0.2.18",
    protocol: "goldsrc",
    docker: false,
    nativeGames: [
      "ahl",
      "bb",
      "bd",
      "cs",
      "cscz",
      "dmc",
      "dod",
      "hldm",
      "ns",
      "opfor",
      "ricochet",
      "sven",
      "tfc",
      "ts",
      "vs",
    ],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-userid",
        handler: "players.kick",
        params: {
          playerId: {
            type: "integer",
            min: 1,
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
        id: "players.ban-userid",
        handler: "players.ban",
        params: {
          playerId: {
            type: "integer",
            min: 1,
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
        id: "players.ban-permanent-userid",
        handler: "players.ban-permanent",
        params: {
          playerId: {
            type: "integer",
            min: 1,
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
        id: "bans.list-whole",
        handler: "bans.list",
        params: {},
      },
      {
        id: "bans.remove-steam2",
        handler: "bans.remove",
        params: {
          identityId: {
            type: "string",
            pattern: "^(?:STEAM_[0-5]:[01]:[0-9]{1,10}|VALVE_[0-9A-Za-z_:-]{1,32})$",
            maxLength: 40,
          },
        },
      },
    ],
  },
  battleye: {
    since: "0.2.18",
    protocol: "bercon",
    docker: true,
    nativeGames: ["arma3", "dayz"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-hash",
        handler: "players.kick",
        params: {
          playerId: {
            type: "string",
            pattern: "^[0-9a-f]{32}$",
            maxLength: 32,
          },
          playerName: {
            type: "string",
            pattern: "^[^\\p{Cc}\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*$",
            maxLength: 64,
          },
        },
      },
      {
        id: "players.ban-hash",
        handler: "players.ban",
        params: {
          playerId: {
            type: "string",
            pattern: "^[0-9a-f]{32}$",
            maxLength: 32,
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
        id: "players.ban-permanent-hash",
        handler: "players.ban-permanent",
        params: {
          playerId: {
            type: "string",
            pattern: "^[0-9a-f]{32}$",
            maxLength: 32,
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
        id: "bans.remove-hash",
        handler: "bans.remove",
        params: {
          identityId: {
            type: "string",
            pattern: "^[0-9a-f]{32}$",
            maxLength: 32,
          },
        },
      },
    ],
  },
  conan: {
    since: "0.2.18",
    protocol: "source",
    docker: false,
    nativeGames: ["ce"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-platform",
        handler: "players.kick",
        params: {
          playerId: {
            type: "string",
            pattern: "^[A-Za-z0-9_-]{4,64}$",
            maxLength: 64,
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
  palworld: {
    since: "0.2.18",
    protocol: "source",
    docker: false,
    nativeGames: ["pw"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-steam-prefix",
        handler: "players.kick",
        params: {
          playerId: {
            type: "string",
            pattern: "^(?:steam_)?[0-9]{17}$",
            maxLength: 23,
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
  "seven-days": {
    since: "0.2.18",
    protocol: "telnet",
    docker: false,
    nativeGames: ["sdtd"],
    controls: [
      {
        id: "players.list",
        handler: "players.list",
        params: {},
      },
      {
        id: "players.kick-userid",
        handler: "players.kick",
        params: {
          playerId: {
            type: "integer",
            min: 1,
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
} as const satisfies Record<string, CoreRconDialect>;
