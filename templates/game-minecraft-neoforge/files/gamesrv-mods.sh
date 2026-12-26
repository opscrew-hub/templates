#!/bin/sh
# GameSrv replaces this file: the mod and loader install script for minecraft-neoforge. No mod or loader
# installer is pinned yet, so the image installs the loader version of the settings, until GameSrv
# writes this script from opscrew/game/minecraft-neoforge/mods.yaml in a pull request to this
# repository. Change the mods in GameSrv, not here.
#
# `opscrew-game-entrypoint.sh` runs `mods.sh start` as the game's user, the owner of `/data`. It takes
# away the image's own download settings, so nothing unchecked is installed, and starts the image,
# which runs this script again, without arguments, right before the game (`PRE_START_SCRIPT`).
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
