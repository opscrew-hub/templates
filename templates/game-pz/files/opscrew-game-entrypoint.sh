#!/bin/sh
# OpsCrew's entrypoint for a LinuxGSM game server. Before the game server starts, it runs the
# game's own update once when OpsCrew's game agent asked for one, then starts the game through
# LinuxGSM's entrypoint.
#
# `pnpm games:generate` copies this file from the catalog's `scripts/games/` into every LinuxGSM
# game template. Edit it there and run the generator again; never edit a template's copy.
#
# The request (OpsCrew's game server agent guide, "The game's own update"): the file
# /opscrew-control/update-request holds one line, a request id and a newline. Its folder is
# read-only here and is mounted only when the server's agent may update the game. The agent
# writes the file atomically, after the world backup succeeded, then starts this container. No
# file means no update was asked for.
#
# At each start:
# - no file, or an id already applied: nothing is updated;
# - a new id: LinuxGSM's `update` runs once, through LinuxGSM's entrypoint (which prepares the
#   container and runs the command as the `linuxgsm` user). The id is then recorded as applied in
#   the game's data folder, even when the update failed, so a broken update doesn't run again at
#   every restart; a new request brings a new id;
# - an id that isn't 1 to 128 letters, digits, `.`, `_` or `-`, starting with a letter or a
#   digit, is ignored and logged. The file's text is never run, and only a checked id is printed.
# Then LinuxGSM's entrypoint replaces this script and starts the game with the container's
# arguments. LinuxGSM's own update at each start (`UPDATE_ON_START`) stays off.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -u

root=${OPSCREW_GAME_ROOT:-}
request=$root/opscrew-control/update-request
applied=$root/data/.opscrew-update-applied
linuxgsm=$root/app/entrypoint.sh

# The characters of a request id, spelled out so no locale's ranges widen them.
alnum=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789

log() {
  printf 'OpsCrew: %s\n' "$1"
}

# Whether $1 is a request id: ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$.
is_request_id() {
  case $1 in
    "" | [!$alnum]* | *[!$alnum._-]*) return 1 ;;
  esac
  [ "${#1}" -le 128 ]
}

# The first 256 bytes of the file $1 (an id is one short line); nothing when it can't be read.
# Read through $(...), which drops the trailing newline.
read_short() {
  head -c 256 -- "$1" 2>/dev/null || :
}

# Records $1 as the applied request: a temporary file renamed into place.
record() {
  tmp=
  if tmp=$(mktemp "$applied.XXXXXX") && printf '%s\n' "$1" >"$tmp" && mv -f -- "$tmp" "$applied"
  then
    return 0
  fi
  if [ -n "$tmp" ]; then rm -f -- "$tmp"; fi
  log "couldn't record the update request $1 as applied, so the next start runs the update again"
}

if [ -f "$request" ]; then
  id=$(read_short "$request")
  if ! is_request_id "$id"; then
    log "the update request doesn't hold a valid request id (1 to 128 letters, digits, '.', '_' or '-', starting with a letter or a digit), so it is ignored and the game starts without an update"
  elif [ -f "$applied" ] && [ "$id" = "$(read_short "$applied")" ]; then
    log "the update request $id was applied already"
  else
    log "running LinuxGSM's update for the update request $id"
    # At most 4 hours: a hung SteamCMD (a Steam outage, a stuck login) must not keep the game down.
    timeout -s INT 4h /bin/bash "$linuxgsm" update
    status=$?
    if [ "$status" -eq 0 ]; then
      log "LinuxGSM's update finished"
    else
      log "LinuxGSM's update failed (exit status $status); the game starts with the build it has (on a fresh install, the start installs the latest build), and a new update request tries again"
    fi
    record "$id"
  fi
fi

exec /bin/bash "$linuxgsm" "$@"
