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
# it. A password the owner set in LinuxGSM's config is used instead. For a start that goes around
# this script, LinuxGSM's own setting gives a password made at random at that moment. Project
# Zomboid's step, pz.sh, says more about both, and about how LinuxGSM starts a game (v26.6.0,
# command_start.sh).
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
server=${GAMESERVER:-rustserver}
config=$root/data/config-lgsm/$server

password=${RUST_RCON_PASSWORD:-}
# What the random value of LinuxGSM's own setting begins with.
unused=not-used-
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

# Has LinuxGSM's own setting be a new random value each time LinuxGSM reads it, unless the owner set
# one: a line at the end of the last config file LinuxGSM reads, so it sees what every other line
# gave. No password is stored. A copy with the file's other lines, owner and mode replaces it only
# when it is whole; a link in its place is left alone. The game starts through this script whatever
# fails here.
random_setting() {
  last=$config/secrets-$server.cfg
  new=$last.opscrew
  setting=rconpassword
  line=$(cat <<LINES
# The RCON password is the project's secret RUST_RCON_PASSWORD, unless you set one in these files.
case \${$setting:-} in "" | "\$(sed -n 's/^$setting="\([^"]*\)".*/\1/p' "\${configdirserver}/_default.cfg")") $setting="$unused\$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')" ;; esac
LINES
  )
  if [ -f "$last" ] && [ "$(tail -n 2 "$last")" = "$line" ]; then return 0; fi
  if [ ! -L "$config" ] && [ ! -L "$last" ] && mkdir -p "$config" && rm -f "$new" &&
    { [ ! -f "$last" ] || cp -p "$last" "$new"; } &&
    { [ ! -f "$last" ] || grep -vxF -e "$line" "$last" || :; printf '%s\n' "$line"; } >"$new" &&
    mv -f "$new" "$last"; then
    return 0
  fi
  rm -f "$new"
  printf 'OpsCrew: %s\n' "couldn't write to ${last#"$root"}" >&2
}

# Says $1 in the game's console log. LinuxGSM starts that log just after it starts the game, so an
# earlier line would be lost.
log_launch() {
  sleep 1
  printf 'OpsCrew: %s\n' "$1"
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

  # LinuxGSM's own setting isn't the owner's.
  case $configured in "NOT SET" | "$unused"*) configured= ;; esac
  setting=rconpassword
  default=$(sed -n "s/^$setting=\"\([^\"]*\)\".*/\1/p" "$config/_default.cfg" 2>/dev/null)
  if [ -n "$configured" ] && [ -n "$default" ] && [ "$configured" != "$default" ]; then
    log_launch "the RCON password is the one set in LinuxGSM's config"
    password=$configured
  fi
  exec "$@" +rcon.password "$password"
fi

unset GAMESRV_AGENT_TOKEN

# First, so a start this script refuses has it too.
random_setting

if [ "$#" -eq 0 ]; then
  (check_password) || exit 1
  (check_launch) || exit 1
  printf 'OpsCrew: %s\n' "the RCON password is the project's secret RUST_RCON_PASSWORD"
fi

exec "$next" "$@"
