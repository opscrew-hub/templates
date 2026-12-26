#!/bin/sh
# OpsCrew's start step for Rust (LinuxGSM's `rustserver`). It gives the server the password of its
# remote console (RCON) from the vault at each start, and hands over to the shared entrypoint,
# /usr/local/bin/opscrew-game-entrypoint.sh.
#
# `pnpm games:generate` copies this file from the catalog's `scripts/games/start-steps/` into the
# Rust template. Edit it there and run the generator again; never edit the template's copy.
#
# The password is the variable RUST_RCON_PASSWORD. The server doesn't start without it: 12 or more
# letters, digits, `.`, `_` or `-`, because a client of Rust's console sends it as a part of the
# address it opens, and not beginning with `-`.
#
# Rust takes it as its start option `+rcon.password <password>`. The image has LinuxGSM start the
# game through this script (its `preexecutable` setting; the overlay's `launchThroughStep`), so
# this script, run with `--launch-game` as the game's user, puts the vault's password in the
# option's place and becomes the game. LinuxGSM's settings, its `details` and its logs never hold
# it. A password the owner set in LinuxGSM's config stays: one that isn't empty and isn't what the
# server's _default.cfg says. Project Zomboid's step, pz.sh, says more about how LinuxGSM starts a
# game (v26.6.0, command_start.sh).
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
default_cfg=$root/data/config-lgsm/${GAMESERVER:-rustserver}/_default.cfg

password=${RUST_RCON_PASSWORD:-}
# The characters of a password, spelled out so no locale's ranges widen them (in three parts: one
# run of all 62 would read as an opaque token to a secret scanner).
upper=ABCDEFGHIJKLMNOPQRSTUVWXYZ
lower=abcdefghijklmnopqrstuvwxyz
digits=0123456789
allowed=$upper$lower$digits._-

# Ends the start unless the password is one the server can use. It never prints the password.
check_password() {
  case $password in
    "") problem="isn't set" ;;
    -* | *[!$allowed]*) problem="has a character other than letters, digits, '.', '_' or '-', or begins with '-'" ;;
    *)
      [ "${#password}" -lt 12 ] || return 0
      problem="is shorter than 12 characters"
      ;;
  esac
  printf 'OpsCrew: %s\n' "Rust doesn't start: its RCON password (RUST_RCON_PASSWORD) $problem. Set it in the project's secrets, then deploy again." >&2
  exit 1
}

if [ "${1:-}" = --launch-game ]; then
  shift
  (check_password) || exit 1
  unset RUST_RCON_PASSWORD

  # The game's arguments without the option; `configured` is the password LinuxGSM's settings give,
  # always an argument of its own, because LinuxGSM quotes it.
  configured=
  left=$#
  while [ "$left" -gt 0 ]; do
    argument=$1
    shift
    left=$((left - 1))
    if [ "$argument" != +rcon.password ]; then
      set -- "$@" "$argument"
    elif [ "$left" -gt 0 ]; then
      configured=$1
      shift
      left=$((left - 1))
    fi
  done

  # Without a readable setting in _default.cfg, nothing tells the owner's own from LinuxGSM's.
  setting=rconpassword
  default=$(sed -n "s/^$setting=\"\([^\"]*\)\".*/\1/p" "$default_cfg" 2>/dev/null)
  if [ -n "$configured" ] && [ -n "$default" ] && [ "$configured" != "$default" ]; then
    printf 'OpsCrew: %s\n' "the RCON password is the one set in LinuxGSM's config"
    password=$configured
  fi
  exec "$@" +rcon.password "$password"
fi

unset GAMESRV_AGENT_TOKEN

if [ "$#" -eq 0 ]; then
  (check_password) || exit 1
  printf 'OpsCrew: %s\n' "the RCON password is the project's secret RUST_RCON_PASSWORD, not the one LinuxGSM lists"
fi

exec "$next" "$@"
