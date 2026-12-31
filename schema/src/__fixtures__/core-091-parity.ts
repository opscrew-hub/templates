/**
 * Parity constants pinned against OpsCrew Core feature 091 (ADR 0043, 2026-12-17 amendment on
 * individually granted typed controls).
 *
 * Source commit in `opscrew-hub/opscrew`: `2adb62f0e12892d1edfd5025d29d6940bcc2c1d3`
 * Exact core file: `packages/plan-schema/src/game-server.ts`
 *   - `GAME_CONTROL_LIMITS` (`controls`, `version`, `stringLength`, `enumValues`, `enumValueLength`)
 *   - `GAME_CONTROL_ID_RE`
 *   - `GAME_CONTROL_PARAM_NAME_RE`
 *   - `GAME_SERVER_RUNTIMES` (`docker`, `linuxgsm`)
 *   - `GAME_SERVER_CONSOLES` (`attach`, `linuxgsm`, `rcon`)
 *   - `rcon.protocol` (`source`, `bercon`)
 */

export const CORE_091_PARITY_COMMIT = "2adb62f0e12892d1edfd5025d29d6940bcc2c1d3";
export const CORE_091_PARITY_FILE = "packages/plan-schema/src/game-server.ts";

/** Limits shared with Core 091 (`GAME_CONTROL_LIMITS` in `packages/plan-schema/src/game-server.ts`). */
export const CORE_091_GAME_CONTROL_LIMITS = {
  controls: 32,
  version: 999,
  stringLength: 128,
  enumValues: 32,
  enumValueLength: 64,
} as const;

/** Templates-only metadata and ReDoS guard limits layered on top of Core 091. */
export const TEMPLATES_GAME_CONTROL_EXTRA_LIMITS = {
  inputsPerControl: 16,
  labelLength: 80,
  descriptionLength: 300,
  promptLength: 200,
  patternLength: 256,
  maxChoicePoints: 3,
  maxWaysToMatch: 10_000,
} as const;

export const CORE_091_GAME_CONTROL_ID_PATTERN = "^[a-z][a-z0-9-]{1,31}\\.[a-z][a-z0-9-]{1,31}$";
export const CORE_091_GAME_CONTROL_PARAM_NAME_PATTERN = "^[a-z][a-zA-Z0-9]{0,31}$";
export const CORE_091_RUNTIMES = ["docker", "linuxgsm"] as const;
export const CORE_091_CONSOLES = ["attach", "linuxgsm", "rcon"] as const;
export const CORE_091_RCON_PROTOCOL_CAPABILITIES = ["rcon.source", "rcon.bercon"] as const;
