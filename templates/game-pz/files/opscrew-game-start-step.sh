#!/bin/sh
# OpsCrew's start step for Project Zomboid (LinuxGSM's `pzserver`). It gives the server its admin
# password from the vault at each start, and hands over to the shared entrypoint,
# /usr/local/bin/opscrew-game-entrypoint.sh.
#
# `pnpm games:generate` copies this file from the catalog's `scripts/games/start-steps/` into the
# Project Zomboid template. Edit it there and run the generator again; never edit the template's
# copy.
#
# The password is the variable PZ_ADMIN_PASSWORD. The server doesn't start without it: it has to be
# 12 or more visible ASCII characters with no space, and may not begin with `-`, which would read
# as another option.
#
# Project Zomboid takes the password only as its start option `-adminpassword <password>`. With
# that option it creates the `admin` account at the first start, and gives the account that password
# at every later start, so a password changed here counts from the next start on.
#
# How the password reaches the game, and only the game (LinuxGSM v26.6.0, commit 9ca2e951c6e1,
# lgsm/modules/ in
# https://github.com/GameServerManagers/LinuxGSM/tree/9ca2e951c6e15d4db7184a60e1fd8a831b2cdb0f):
# - command_start.sh starts the game in tmux with the line
#   "${preexecutable} ${executable} ${startparameters}", which tmux runs through the shell, and
#   the server's _default.cfg puts "-adminpassword ${adminpassword}" into `startparameters`.
# - The image sets `preexecutable` to this script with `--launch-game` (the overlay's
#   `launchThroughStep`; it is the Dockerfile's ENV, so a LinuxGSM command run with `docker exec`
#   has it too). Project Zomboid's _default.cfg doesn't set
#   it; one set in LinuxGSM's own config replaces it, and with it this step.
# - Run so, as the game's user, this script puts the vault's password in the option's place and
#   starts the game. LinuxGSM's settings, its `details` and its logs never hold it.
# - A password the owner set in LinuxGSM's config stays: one that isn't empty and isn't what
#   _default.cfg says.
# - The game's launcher, ProjectZomboid64, prints each of its arguments (`pzexe: arg: …`), and
#   LinuxGSM keeps the game's output as its console log. So the output goes through sed, line by
#   line, which puts `[admin password]` in the password's place. Only the output does: the game
#   reads its console commands from the terminal as before.
#
# Given arguments (one LinuxGSM command, such as `update`), it hands them over as they are.
#
# The game agent's token, GAMESRV_AGENT_TOKEN, is the agent worker's alone: it leaves the
# environment as this script starts.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -u

root=${OPSCREW_GAME_ROOT:-}
next=$root/usr/local/bin/opscrew-game-entrypoint.sh
default_cfg=$root/data/config-lgsm/${GAMESERVER:-pzserver}/_default.cfg

password=${PZ_ADMIN_PASSWORD:-}

# Ends the start unless the password is one the server can use. It never prints the password.
check_password() {
  LC_ALL=C
  case $password in
    "") problem="isn't set" ;;
    -* | *[![:graph:]]*) problem="has a space or another character that can't be used, or begins with '-'" ;;
    *)
      [ "${#password}" -lt 12 ] || return 0
      problem="is shorter than 12 characters"
      ;;
  esac
  printf 'OpsCrew: %s\n' "Project Zomboid doesn't start: its admin password (PZ_ADMIN_PASSWORD) $problem. Set it in the project's secrets, then deploy again." >&2
  exit 1
}

if [ "${1:-}" = --launch-game ]; then
  shift
  (check_password) || exit 1
  unset PZ_ADMIN_PASSWORD

  # The game's arguments without the option; `configured` is the password LinuxGSM's settings give.
  # A word after the option that begins with `-` is the next option: the setting is empty.
  configured=
  hidden_in=
  left=$#
  while [ "$left" -gt 0 ]; do
    argument=$1
    shift
    left=$((left - 1))
    if [ "$argument" != -adminpassword ]; then
      set -- "$@" "$argument"
      continue
    fi
    [ "$left" -gt 0 ] || continue
    case $1 in
      -*) ;;
      *)
        configured=$1
        shift
        left=$((left - 1))
        ;;
    esac
  done

  # Without a readable setting in _default.cfg, nothing tells the owner's own from LinuxGSM's.
  setting=adminpassword
  default=$(sed -n "s/^$setting=\"\([^\"]*\)\".*/\1/p" "$default_cfg" 2>/dev/null)
  if [ -n "$configured" ] && [ -n "$default" ] && [ "$configured" != "$default" ]; then
    printf 'OpsCrew: %s\n' "the admin password is the one set in LinuxGSM's config"
    password=$configured
    # It may be a short, common word, so only the launcher's own lines are changed for it.
    hidden_in='/^pzexe/'
  fi

  # The password as a sed pattern. sed reads its script from a here-document, not from its command
  # line, and outlives the signals that end the game, so the game's last lines still arrive.
  pattern=$(printf '%s' "$password" | LC_ALL=C sed 's/[][\\.*^$/]/\\&/g')
  "$@" -adminpassword "$password" 2>&1 | {
    trap '' HUP INT TERM
    LC_ALL=C exec sed -u -f /dev/fd/3 3<<SCRIPT
${hidden_in}s/$pattern/[admin password]/g
SCRIPT
  }
  exit
fi

unset GAMESRV_AGENT_TOKEN

if [ "$#" -eq 0 ]; then
  (check_password) || exit 1
  printf 'OpsCrew: %s\n' "the admin password is the project's secret PZ_ADMIN_PASSWORD, not the one LinuxGSM lists"
fi

exec "$next" "$@"
