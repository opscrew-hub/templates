#!/bin/sh
# GameSrv replaces this file: the mod and loader install script for minecraft-neoforge. No mod or
# loader installer is pinned yet, so this starter is a safe no-op until GameSrv rewrites it with
# opscrew/game/minecraft-neoforge/mods.yaml in a pull request to this repository. Change the mods
# in GameSrv, not here.
#
# Contract with `opscrew-game-entrypoint.sh` and `itzg/minecraft-server` (G221d):
# - `mods.sh start [...]`: runs before `/image/scripts/start` as the container's user (`root`);
#   when rewritten by GameSrv, this root `start` phase may only place and verify pinned installer
#   files (with ownership `1000:1000` for `minecraft`), unset itzg's own mod/pack download
#   variables (as of `2026.12.0`) so GameSrv owns `/data/mods`, export `PRE_START_SCRIPT` to this
#   script, and exec `/image/scripts/start`.
# - `mods.sh` (no arguments): runs as `PRE_START_SCRIPT` after itzg drops to `minecraft`
#   (`1000:1000`), right before the JVM starts.
set -eu

root=${OPSCREW_GAME_ROOT:-}
IMAGE_START="$root/image/scripts/start"
PRE_START="$root/opt/gamesrv/mods.sh"

if [ "${1-}" = start ]; then
  shift
  # Unset itzg/minecraft-server's own mod/pack/loader download variables (as of 2026.12.0).
  unset MODRINTH_PROJECTS MODRINTH_DOWNLOAD_DEPENDENCIES CURSEFORGE_FILES MODS MODS_FILE PLUGINS \
    PLUGINS_FILE MODPACK MODPACK_PLATFORM MOD_PLATFORM GENERIC_PACK GENERIC_PACKS \
    APPLY_EXTRA_FILES MODRINTH_MODPACK CF_SLUG CF_PAGE_URL CF_API_KEY CF_MODPACK_ZIP \
    CF_MODPACK_MANIFEST PACKWIZ_URL DATAPACKS DATAPACKS_FILE SPIGET_RESOURCES REMOVE_OLD_MODS \
    FABRIC_LAUNCHER_URL FORGE_INSTALLER_URL NEOFORGE_INSTALLER_URL LOAD_ENV_FROM_GENERIC_PACK \
    LOAD_ENV_FROM_FILE LOAD_ENV_FROM_ARCHIVE LOAD_ENV_FROM_ARCHIVE_ENTRY
  PRE_START_SCRIPT=$PRE_START
  export PRE_START_SCRIPT
  exec "$IMAGE_START" "$@"
fi

exit 0
