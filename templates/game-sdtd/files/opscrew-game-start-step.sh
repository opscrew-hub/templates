#!/bin/sh
# OpsCrew's start step for 7 Days to Die (LinuxGSM's `sdtdserver`). It gives the server the
# project's choice of who can join, and hands over to the shared entrypoint,
# /usr/local/bin/opscrew-game-entrypoint.sh.
#
# `pnpm games:generate` copies this file from the catalog's `scripts/games/start-steps/` into the
# 7 Days to Die template. Edit it there and run the generator again; never edit the template's copy.
#
# The choice is the variable SDTD_PLAYERS:
# - `steam`, also when it isn't set: Steam players only. The server doesn't sign in to Epic Online
#   Services, which refuses servers it hasn't seen before since late December 2026, so the first
#   start would fail. Easy Anti-Cheat needs that sign-in, so it is off.
# - `crossplay`: Steam and console players, through Epic Online Services, with Easy Anti-Cheat on.
#
# How it reaches the game (LinuxGSM v26.6.0, commit 9ca2e951c6e1, lgsm/modules/command_start.sh in
# https://github.com/GameServerManagers/LinuxGSM/tree/9ca2e951c6e15d4db7184a60e1fd8a831b2cdb0f):
# LinuxGSM starts the game in tmux with the line "${preexecutable} ${executable}
# ${startparameters}". The image sets `preexecutable` to this script with `--launch-game` (the
# overlay's `launchThroughStep`), which adds the choice's start options. The game takes them over
# its platform.cfg and its server config, so neither file changes, and an update that puts them
# back changes nothing. An option the owner gives in LinuxGSM's `startparameters` stays as it is.
#
# Given arguments (one LinuxGSM command, such as `update`), it hands them over as they are.
#
# The game agent's token, GAMESRV_AGENT_TOKEN, is the agent worker's alone: it leaves the
# environment as this script starts.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -u

next=${OPSCREW_GAME_ROOT:-}/usr/local/bin/opscrew-game-entrypoint.sh

case ${SDTD_PLAYERS:-steam} in
  steam)
    options="crossplatform=None serverplatforms=Steam,LAN EACEnabled=false ServerAllowCrossplay=false"
    says="Steam players can join; Easy Anti-Cheat is off"
    ;;
  crossplay)
    options="EACEnabled=true ServerAllowCrossplay=true"
    says="Steam and console players can join once Epic Online Services accepts the server; when the game's log says NoLoginTicket, Epic refused it"
    ;;
  *)
    printf 'OpsCrew: %s\n' "7 Days to Die doesn't start: SDTD_PLAYERS has to be steam or crossplay. Change it in the project's settings, then deploy again." >&2
    exit 1
    ;;
esac

if [ "${1:-}" = --launch-game ]; then
  shift
  for option in $options; do
    given=
    for argument in "$@"; do
      case $argument in "-${option%%=*}="*) given=yes ;; esac
    done
    [ -n "$given" ] || set -- "$@" "-$option"
  done
  exec "$@"
fi

unset GAMESRV_AGENT_TOKEN
[ "$#" -gt 0 ] || printf 'OpsCrew: %s\n' "$says"
exec "$next" "$@"
