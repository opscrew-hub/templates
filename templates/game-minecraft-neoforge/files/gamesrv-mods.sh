#!/bin/sh
# GameSrv replaces this file: the mod and loader install script for minecraft-neoforge. No mod or
# loader installer is pinned yet, so the `PRE_START_SCRIPT` step installs nothing and writes
# nothing. When a member pins a loader installer, modpack, or mod in GameSrv, GameSrv writes this
# file again, with opscrew/game/minecraft-neoforge/mods.yaml, in a pull request to this repository.
# Change the mods in GameSrv, not here.
#
# Contract with `opscrew-game-entrypoint.sh` and `itzg/minecraft-server` (G221d):
# - `mods.sh start [...]`: runs before `/image/scripts/start` as the container's user, unsets
#   itzg's own mod/pack download variables so GameSrv owns `/data/mods`, sets `PRE_START_SCRIPT`
#   to this script, and execs `/image/scripts/start`.
# - `mods.sh` (no arguments): runs as `PRE_START_SCRIPT` after itzg drops to `minecraft`, right
#   before the JVM starts.
set -eu

root=${OPSCREW_GAME_ROOT:-}
IMAGE_START="$root/image/scripts/start"
PRE_START="$root/opt/gamesrv/mods.sh"

if [ "${1-}" = start ]; then
  shift
  unset MODRINTH_PROJECTS CURSEFORGE_FILES MODS MODS_FILE PLUGINS PLUGINS_FILE MODPACK \
    MODPACK_PLATFORM MOD_PLATFORM GENERIC_PACK GENERIC_PACKS APPLY_EXTRA_FILES MODRINTH_MODPACK \
    CF_SLUG CF_PAGE_URL REMOVE_OLD_MODS FABRIC_LAUNCHER_URL FORGE_INSTALLER_URL \
    LOAD_ENV_FROM_GENERIC_PACK LOAD_ENV_FROM_FILE LOAD_ENV_FROM_ARCHIVE \
    LOAD_ENV_FROM_ARCHIVE_ENTRY
  PRE_START_SCRIPT=$PRE_START
  export PRE_START_SCRIPT
  exec "$IMAGE_START" "$@"
fi

exit 0
