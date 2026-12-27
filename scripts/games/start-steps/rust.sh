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
# address it opens, and not beginning with `-`. OpsCrew sends console commands only with 24 to 128
# letters and digits, so with any other password the game starts and the log says that they won't work.
#
# Rust takes it as its start option `+rcon.password <password>`. The image has LinuxGSM start the
# game through this script (its `preexecutable` setting; the overlay's `launchThroughStep`), so
# this script, run with `--launch-game` as the game's user, puts the vault's password in the
# option's place and becomes the game. It gives the console's port, 28016, and Rust's web RCON
# (`+rcon.web 1`) the same way, because OpsCrew sends console commands there. LinuxGSM's settings
# for the three don't count, its `details` and its logs never hold the password, and for a start
# that goes around this script its own setting gives a password made at random at that moment.
# Project Zomboid's step, pz.sh, says more about how LinuxGSM starts a game (v26.6.0,
# command_start.sh).
#
# Given arguments (one LinuxGSM command, such as `update`), it hands them over as they are.
#
# The game agent's token, GAMESRV_AGENT_TOKEN, is the agent worker's alone: it leaves the
# environment as this script starts.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -u

unset GAMESRV_AGENT_TOKEN

root=${OPSCREW_GAME_ROOT:-}
next=$root/usr/local/bin/opscrew-game-entrypoint.sh
server=${GAMESERVER:-rustserver}
config=$root/data/config-lgsm/$server

password=${RUST_RCON_PASSWORD:-}
# The characters of a password, spelled out so no locale's ranges widen them (in three parts: one
# run of all 62 would read as an opaque token to a secret scanner).
upper=ABCDEFGHIJKLMNOPQRSTUVWXYZ
lower=abcdefghijklmnopqrstuvwxyz
digits=0123456789
alnum=$upper$lower$digits
allowed=$alnum._-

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

# Says so when OpsCrew's console can't use the password, though the game can. It never prints it.
check_console() {
  case $password in
    *[!$alnum]*) ;;
    *) if [ "${#password}" -ge 24 ] && [ "${#password}" -le 128 ]; then return 0; fi ;;
  esac
  printf 'OpsCrew: %s\n' "with OpsCrew 0.2.18 or later, console commands don't reach the game: they need a password of 24 to 128 letters and digits, and RUST_RCON_PASSWORD isn't one. To have OpsCrew make one, run: opscrew rotate app:RUST_RCON_PASSWORD"
}

# The files of LinuxGSM's config that are the owner's and set $1, one path a line.
files_with() {
  for file in "$config/common.cfg" "$config/secrets-common.cfg" "$config/$server.cfg" "$config/secrets-$server.cfg"; do
    if grep -qs "^[[:blank:]]*$1=" "$file"; then printf '%s\n' "$file"; fi
  done
}

# Ends the start when LinuxGSM's config has the game started without this script.
check_launch() {
  replaced=$(files_with preexecutable | head -n 1)
  [ -n "$replaced" ] || return 0
  printf 'OpsCrew: %s\n' "Rust doesn't start: ${replaced#"$root"} sets preexecutable, so the game would start without the project's RCON password. Remove that line, then start the app again." >&2
  exit 1
}

# Has LinuxGSM's own setting be a new random value each time LinuxGSM reads it: a line at the end of
# the last config file LinuxGSM reads, so it counts over every other. No password is stored. A copy
# with the file's other lines, owner and mode replaces it only when it is whole; a link in its place
# is left alone. The game starts through this script whatever fails here.
random_setting() {
  last=$config/secrets-$server.cfg
  new=$last.opscrew
  setting=rconpassword
  line=$(cat <<LINES
# The RCON password is the project's secret RUST_RCON_PASSWORD. One set in these files isn't used.
$setting="not-used-\$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
LINES
  )
  if [ -f "$last" ] && [ "$(tail -n 2 "$last")" = "$line" ]; then return 0; fi
  # The lines of an earlier version of this script go too.
  own="^# The RCON password is the project's secret|^case ..rconpassword:-. in |^rconpassword=.not-used-"
  if [ ! -L "$config" ] && [ ! -L "$last" ] && mkdir -p "$config" && rm -f "$new" &&
    { [ ! -f "$last" ] || cp -p "$last" "$new"; } &&
    { [ ! -f "$last" ] || grep -avE "$own" "$last" || :; printf '%s\n' "$line"; } >"$new" &&
    mv -f "$new" "$last"; then
    return 0
  fi
  rm -f "$new"
  printf 'OpsCrew: %s\n' "couldn't write to ${last#"$root"}" >&2
}

if [ "${1:-}" = --launch-game ]; then
  shift
  (check_password) || exit 1
  unset RUST_RCON_PASSWORD

  # The game's arguments without LinuxGSM's own values of the three, which Rust takes after a `-` too.
  left=$#
  while [ "$left" -gt 0 ]; do
    argument=$1
    shift
    left=$((left - 1))
    case $argument in
      [-+]rcon.password | [-+]rcon.port | [-+]rcon.web)
        if [ "$left" -gt 0 ]; then
          shift
          left=$((left - 1))
        fi
        ;;
      *) set -- "$@" "$argument" ;;
    esac
  done
  exec "$@" +rcon.port 28016 +rcon.web 1 +rcon.password "$password"
fi

# First, so a start this script refuses has it too.
random_setting

if [ "$#" -eq 0 ]; then
  (check_password) || exit 1
  (check_launch) || exit 1
  printf 'OpsCrew: %s\n' "the RCON password is the project's secret RUST_RCON_PASSWORD"
  check_console
fi

exec "$next" "$@"
