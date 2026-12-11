#!/bin/sh
# OpsCrew's start step for Valheim (LinuxGSM's `vhserver`). When the BepInEx pack is in the
# server's folder, the game process starts with BepInEx's variables, so BepInEx loads, and with it
# the plugins in serverfiles/BepInEx/plugins; without the pack, the game starts as LinuxGSM starts
# it. Then it hands over to the shared entrypoint, /usr/local/bin/opscrew-game-entrypoint.sh.
#
# `pnpm games:generate` copies this file from the catalog's `scripts/games/start-steps/` into the
# Valheim template. Edit it there and run the generator again; never edit the template's copy.
#
# The variables, as BepInExPack_Valheim's start_server_bepinex.sh exports them (the pack:
# https://thunderstore.io/c/valheim/p/denikson/BepInExPack_Valheim/; read in its 5.4.2360 archive,
# https://thunderstore.io/package/download/denikson/BepInExPack_Valheim/5.4.2360/, on 2026-12-11;
# its README, "Configuration (Linux, server)", starts the server through that script):
#   DOORSTOP_ENABLED=1
#   DOORSTOP_TARGET_ASSEMBLY=./BepInEx/core/BepInEx.Preloader.dll
#   LD_LIBRARY_PATH="./doorstop_libs:$LD_LIBRARY_PATH"
#   LD_PRELOAD="libdoorstop_x64.so:$LD_PRELOAD"
#   SteamAppId=892970
# Its other line, LD_LIBRARY_PATH="./linux64:$LD_LIBRARY_PATH", LinuxGSM's fix_vh.sh exports at
# every start already. The paths are relative to the game's folder, where LinuxGSM starts the game.
#
# How they reach the game, and only the game (LinuxGSM v26.6.0, commit 9ca2e951c6e1, lgsm/modules/
# in https://github.com/GameServerManagers/LinuxGSM/tree/9ca2e951c6e15d4db7184a60e1fd8a831b2cdb0f):
# - command_start.sh changes to the game's folder (`cd "${executabledir}"`) and starts the game in
#   tmux with the line "${preexecutable} ${executable} ${startparameters}", which tmux runs through
#   the shell. `preexecutable` is one of LinuxGSM's settings; neither Valheim's _default.cfg nor
#   LinuxGSM's common and instance config templates set it, so the value this script exports
#   reaches LinuxGSM's own Bash as it is. A `preexecutable` set in LinuxGSM's config replaces it.
# - That value names this script with `--launch-game`. Run so, as the game's user, it checks for the
#   pack at the moment the game starts, after LinuxGSM's install and update and the mod install
#   script (which unpacks a newly pinned pack at that same start), sets the variables when the pack
#   is there, and replaces itself with the game.
# - So no other process gets them. An LD_PRELOAD exported to LinuxGSM would preload Doorstop into
#   tmux and every command LinuxGSM runs from the game's folder; fix_vh.sh puts LD_PRELOAD into
#   `preexecutable` for that reason too.
# - fix_vh.sh sets the same variables only when LinuxGSM's own mods list, installed-mods.txt, names
#   `bepinexvh`; the mod install script doesn't write that list, and this script doesn't rely on it.
# - A LinuxGSM command run any other way than the container's start (`docker exec`, cron) doesn't
#   get the exported value, so a game it starts runs without BepInEx. Nor does LinuxGSM's monitor,
#   which the base image's health check runs and which restarts a crashed game; OpsCrew's Compose
#   turns that health check off for a game.
#
# The pack is there when serverfiles/BepInEx/core/BepInEx.Preloader.dll is a plain file and neither
# it nor BepInEx or BepInEx/core is a symbolic link, so a link never points the check out of
# serverfiles.
#
# Given arguments (one LinuxGSM command, such as `update`), it hands them over as they are, with the
# same `preexecutable`.
#
# The game agent's token, GAMESRV_AGENT_TOKEN, is the agent worker's alone: it leaves the
# environment as this script starts.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -u

root=${OPSCREW_GAME_ROOT:-}
serverfiles=$root${LGSM_SERVERFILES:-/data/serverfiles}
next=$root/usr/local/bin/opscrew-game-entrypoint.sh
self=$root/usr/local/bin/opscrew-game-start-step.sh

if [ "${1:-}" = --launch-game ]; then
  shift
  bepinex=$serverfiles/BepInEx
  preloader=$bepinex/core/BepInEx.Preloader.dll
  if [ -f "$preloader" ] && [ ! -L "$bepinex" ] && [ ! -L "$bepinex/core" ] &&
    [ ! -L "$preloader" ]; then
    printf 'OpsCrew: %s\n' "BepInEx is in the server's folder, so Valheim starts with it"
    export DOORSTOP_ENABLED=1
    export DOORSTOP_TARGET_ASSEMBLY=./BepInEx/core/BepInEx.Preloader.dll
    export LD_LIBRARY_PATH="./doorstop_libs:${LD_LIBRARY_PATH:-}"
    export LD_PRELOAD="libdoorstop_x64.so:${LD_PRELOAD:-}"
    export SteamAppId=892970
  fi
  exec "$@"
fi

unset GAMESRV_AGENT_TOKEN

preexecutable="$self --launch-game"
export preexecutable

exec "$next" "$@"
