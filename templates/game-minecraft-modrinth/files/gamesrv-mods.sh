#!/bin/sh
# GameSrv replaces this file: the Modrinth modpack, mod, and loader install script for
# minecraft-modrinth. Until GameSrv rewrites this file from
# opscrew/game/minecraft-modrinth/mods.yaml in a pull request to this repository, `mods.sh start`
# FAILS CLOSED whenever `GAMESRV_MODRINTH_PACK` is set so the container never boots a bare unpinned
# loader without the pinned modpack. Change the modpack or mods in GameSrv, not here.
#
# Contract with `opscrew-game-entrypoint.sh` and `itzg/minecraft-server` (G221d / G221f):
# - `mods.sh start [...]`: runs before `/image/scripts/start` as `root` under `cap_drop: [ALL]`
#   with `app.capAdd: [SETUID, SETGID]` (no `CAP_CHOWN`, no `CAP_DAC_OVERRIDE`). When rewritten by
#   GameSrv, the `start` phase MUST:
#   1. Drop privileges via `gosu minecraft:minecraft` (or
#      `setpriv --reuid=1000 --regid=1000 --clear-groups`, both permitted by `SETUID`/`SETGID`)
#      for ALL download, SHA-256/SHA-512 verification, and `/data` write work.
#   2. Verify at runtime that `GAMESRV_MODRINTH_PACK` and `GAMESRV_MODRINTH_VERSION` match
#      `modChoiceSchema` (`^[A-Za-z0-9_-]{1,64}$`) / `modrinthIdSchema` (`^[A-Za-z0-9]{8}$`) and
#      exactly equal the pack and version pinned in `mods.yaml` (exit `1` on any mismatch or
#      invalid value); then read `modrinth.index.json`'s `dependencies` (`minecraft`,
#      `fabric-loader` / `forge` / `neoforge`), exit `1` on any mismatch with `VERSION` / `TYPE`,
#      refuse `quilt-loader`, and pin the loader from `dependencies` via a verified local installer
#      path (`FABRIC_LAUNCHER`, `FORGE_INSTALLER`, or `NEOFORGE_INSTALLER`).
#   3. Re-verify every SHA-512 (pack files) and SHA-256 (loader installer) on every start (never
#      trusting cached files in `/data`).
#   4. Enforce an explicit `.mrpack` `overrides/` and `server-overrides/` root allowlist:
#      `config/`, `defaultconfigs/`, `mods/` (subject to `PACK_OVERRIDES` collision rules),
#      `resourcepacks/`, `kubejs/`, and `scripts/`. Reject everything outside those roots by
#      default — including root-level files (`user_jvm_args.txt`, `unix_args.txt`, `run.sh`,
#      `*.jar`, `.opscrew-*`, `server.properties`, `ops.json`, `whitelist.json`,
#      `banned-players.json`, `banned-ips.json`, `eula.txt`, `.rcon-cli.*`) and runtime/loader
#      directories (`libraries/`, `versions/`, `.fabric/`, `world/`) — reject absolute/`..`/
#      symlink entries, and skip `env.server: "unsupported"` files.
#   5. As `root`, ONLY unset itzg's own mod/pack/loader download and version variables (as of
#      `2026.12.0`), export `PRE_START_SCRIPT` and the verified local installer path env var
#      (leaving `TYPE` on the pack's loader, never `MODRINTH`), and `exec` `/image/scripts/start`.
# - `mods.sh` (no arguments): runs as `PRE_START_SCRIPT` after itzg drops to `minecraft`
#   (`1000:1000`), unpacking and SHA-512-verifying the pinned `.mrpack` right before the JVM starts.
set -eu

root=${OPSCREW_GAME_ROOT:-}
IMAGE_START="$root/image/scripts/start"
PRE_START="$root/opt/gamesrv/mods.sh"

if [ "${1-}" = start ]; then
  shift
  # Unset itzg/minecraft-server's own mod/pack/loader download and version variables (as of 2026.12.0).
  unset MODRINTH_PROJECTS MODRINTH_DOWNLOAD_DEPENDENCIES CURSEFORGE_FILES MODS MODS_FILE PLUGINS \
    PLUGINS_FILE MODPACK MODPACK_PLATFORM MOD_PLATFORM GENERIC_PACK GENERIC_PACKS \
    APPLY_EXTRA_FILES MODRINTH_MODPACK MODRINTH_VERSION MODRINTH_VERSION_TYPE \
    MODRINTH_MODPACK_VERSION_TYPE MODRINTH_LOADER MODRINTH_EXCLUDE_FILES \
    MODRINTH_FORCE_INCLUDE_FILES MODRINTH_OVERRIDES_EXCLUSIONS CF_SLUG CF_PAGE_URL CF_API_KEY \
    CF_MODPACK_ZIP CF_MODPACK_MANIFEST PACKWIZ_URL DATAPACKS DATAPACKS_FILE SPIGET_RESOURCES \
    REMOVE_OLD_MODS FABRIC_LAUNCHER_URL FORGE_INSTALLER_URL NEOFORGE_INSTALLER_URL \
    FABRIC_LOADER_VERSION FABRIC_LAUNCHER_VERSION FABRIC_INSTALLER_VERSION FABRIC_LAUNCHER \
    FORGE_VERSION FORGEVERSION FORGE_INSTALLER NEOFORGE_VERSION NEOFORGE_INSTALLER \
    LOAD_ENV_FROM_GENERIC_PACK LOAD_ENV_FROM_FILE LOAD_ENV_FROM_ARCHIVE \
    LOAD_ENV_FROM_ARCHIVE_ENTRY
  if [ -n "${GAMESRV_MODRINTH_PACK+x}${GAMESRV_MODRINTH_VERSION+x}" ]; then
    printf '%s\n' \
      "GameSrv mods: starter mods.sh refuses to start without a pinned Modrinth pack install script. Sync opscrew/game/minecraft-modrinth/mods.yaml in GameSrv before starting the server." >&2
    exit 1
  fi
  PRE_START_SCRIPT=$PRE_START
  export PRE_START_SCRIPT
  exec "$IMAGE_START" "$@"
fi

exit 0
