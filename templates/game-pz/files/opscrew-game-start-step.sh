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
# How the password reaches the game (LinuxGSM v26.6.0, commit 9ca2e951c6e1, lgsm/modules/ in
# https://github.com/GameServerManagers/LinuxGSM/tree/9ca2e951c6e15d4db7184a60e1fd8a831b2cdb0f):
# - command_start.sh starts the game in tmux with the line
#   "${preexecutable} ${executable} ${startparameters}", which tmux runs through the shell.
# - The image sets `preexecutable` to this script with `--launch-game` (the overlay's
#   `launchThroughStep`; it is the Dockerfile's ENV, so a LinuxGSM command run with `docker exec`
#   has it too). Run so, as the game's user, this script puts the vault's password in the option's
#   place and starts the game. LinuxGSM's settings, its `details` and its logs never hold it.
# - LinuxGSM's scripts and the mod install script have the variable in their environment too, and
#   `ps` in the container shows the game's arguments. The game doesn't get the variable.
# - A password the owner set in LinuxGSM's config is used instead.
# - A LinuxGSM command run without the image's environment starts the game without this script. The
#   server then gets a password made at random at that moment: when the container starts, this
#   script puts that into LinuxGSM's own setting, unless the owner set one.
# - A `preexecutable` in LinuxGSM's config would replace this script, so with one the container ends
#   and the log says which line to remove.
# - The game's launcher, ProjectZomboid64, prints each of its arguments (`pzexe: arg: …`), and
#   LinuxGSM keeps the game's output as its console log. So the output goes through sed, line by
#   line, which puts `[admin password]` in the password's place. Only the output does: the game
#   reads its console commands from the terminal as before. The exit code is then sed's, not the
#   game's; LinuxGSM doesn't read it.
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
server=${GAMESERVER:-pzserver}
config=$root/data/config-lgsm/$server

password=${PZ_ADMIN_PASSWORD:-}
# What the random value of LinuxGSM's own setting begins with.
unused=not-used-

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
  printf 'OpsCrew: %s\n' "Project Zomboid doesn't start: ${replaced#"$root"} sets preexecutable, so the game would start without the project's admin password. Remove that line, then start the app again." >&2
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
  setting=adminpassword
  line=$(cat <<LINES
# The admin password is the project's secret PZ_ADMIN_PASSWORD, unless you set one in these files.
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

if [ "${1:-}" = --launch-game ]; then
  shift
  (check_password) || exit 1
  unset PZ_ADMIN_PASSWORD

  # The game's arguments without the option; `configured` is the password LinuxGSM's settings give.
  # A word after the option that begins with `-` is the next option: there is no password.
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
        # LinuxGSM's settings have none.
        if [ "$left" -gt 0 ] && [ "$configured $1" = "NOT SET" ]; then
          configured=
          shift
          left=$((left - 1))
        fi
        ;;
    esac
  done
  case $configured in "$unused"*) configured= ;; esac

  setting=adminpassword
  default=$(sed -n "s/^$setting=\"\([^\"]*\)\".*/\1/p" "$config/_default.cfg" 2>/dev/null)
  if [ -n "$configured" ] && [ -n "$default" ] && [ "$configured" != "$default" ]; then
    # LinuxGSM starts to keep the game's output just after the game's start, so the line waits.
    sleep 1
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

# First, so a start this script refuses has it too.
random_setting

if [ "$#" -eq 0 ]; then
  (check_password) || exit 1
  (check_launch) || exit 1
  printf 'OpsCrew: %s\n' "the admin password is the project's secret PZ_ADMIN_PASSWORD"
fi

exec "$next" "$@"
