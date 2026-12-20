#!/bin/sh
# GameSrv replaces this file: the Modrinth modpack, mod, and loader install script for
# minecraft-modrinth. No modpack or loader installer is pinned yet, so this starter is a safe no-op
# until GameSrv rewrites it with opscrew/game/minecraft-modrinth/mods.yaml in a pull request to
# this repository. Change the modpack or mods in GameSrv, not here.
#
# Contract with `opscrew-game-entrypoint.sh` and `itzg/minecraft-server` (G221d / G221f):
# - `mods.sh start [...]`: runs before `/image/scripts/start` as `root` under `cap_drop: [ALL]`
#   with `app.capAdd: [SETUID, SETGID]` (no `CAP_CHOWN`, no `CAP_DAC_OVERRIDE`). When rewritten by
#   GameSrv, the `start` phase MUST drop privileges via `gosu minecraft:minecraft` (or
#   `setpriv --reuid=1000 --regid=1000 --clear-groups`, both permitted by `SETUID`/`SETGID`) for
#   ALL download, SHA-256/SHA-512 verification, and `/data` write work; `root` ONLY unsets itzg's
#   own mod/pack/loader download variables (as of `2026.12.0`, including `MODRINTH_MODPACK`,
#   `MODRINTH_VERSION`, `MODPACK_PLATFORM`, and `MOD_PLATFORM`), exports `PRE_START_SCRIPT` and the
#   installer path env var (leaving `TYPE` on the pack's loader, never `MODRINTH`), and `exec`s
#   `/image/scripts/start`.
# - `mods.sh` (no arguments): runs as `PRE_START_SCRIPT` after itzg drops to `minecraft`
#   (`1000:1000`), unpacking and SHA-512-verifying the pinned `.mrpack` right before the JVM starts.
set -eu

root=${OPSCREW_GAME_ROOT:-}
IMAGE_START="$root/image/scripts/start"
PRE_START="$root/opt/gamesrv/mods.sh"

if [ "${1-}" = start ]; then
  shift
  # Unset itzg/minecraft-server's own mod/pack/loader download variables (as of 2026.12.0).
  unset MODRINTH_PROJECTS MODRINTH_DOWNLOAD_DEPENDENCIES CURSEFORGE_FILES MODS MODS_FILE PLUGINS \
    PLUGINS_FILE MODPACK MODPACK_PLATFORM MOD_PLATFORM GENERIC_PACK GENERIC_PACKS \
    APPLY_EXTRA_FILES MODRINTH_MODPACK MODRINTH_VERSION MODRINTH_VERSION_TYPE MODRINTH_LOADER \
    MODRINTH_EXCLUDE_FILES MODRINTH_FORCE_INCLUDE_FILES MODRINTH_OVERRIDES_EXCLUSIONS \
    CF_SLUG CF_PAGE_URL CF_API_KEY CF_MODPACK_ZIP CF_MODPACK_MANIFEST PACKWIZ_URL DATAPACKS \
    DATAPACKS_FILE SPIGET_RESOURCES REMOVE_OLD_MODS FABRIC_LAUNCHER_URL FORGE_INSTALLER_URL \
    NEOFORGE_INSTALLER_URL LOAD_ENV_FROM_GENERIC_PACK LOAD_ENV_FROM_FILE LOAD_ENV_FROM_ARCHIVE \
    LOAD_ENV_FROM_ARCHIVE_ENTRY
  PRE_START_SCRIPT=$PRE_START
  export PRE_START_SCRIPT
  exec "$IMAGE_START" "$@"
fi

exit 0
