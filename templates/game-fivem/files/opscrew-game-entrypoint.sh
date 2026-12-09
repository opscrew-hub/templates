#!/bin/sh
# OpsCrew's entrypoint for a LinuxGSM game server. Before the game server starts, it runs the
# game's own update once when OpsCrew's game agent asked for one, starts a loop that keeps a
# liveness file fresh while the game runs, then starts the game through LinuxGSM's entrypoint.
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
# The liveness file: OpsCrew's game agent runs in a container of its own and can't see the game's
# processes, so it tells a running game from a crashed one by the time /data/.opscrew-alive was
# last written. Before handing over, this script starts a loop in the background that every 30
# seconds runs the check LinuxGSM's own status uses (check_status.sh: whether the tmux server on
# LinuxGSM's socket for the game lists the game's session) and, when it does, writes the word
# `alive` to that file. Once the session is gone (the game stopped or crashed) the file is left as
# it is. Before the game's first start there is no socket yet, and nothing is written.
# - Each round (the check and the write) runs as the game's user, through the image's gosu as
#   LinuxGSM's own commands do: the socket is that user's, and the file gets no more rights than
#   the game has. The loop itself only waits, as this script's user: as it starts, LinuxGSM's
#   entrypoint moves the game's user to its home, /data, and sets its ids (usermod), which usermod
#   refuses while it sees a process of that user. So no such process runs between rounds, and
#   the first round comes after the first 30 seconds too.
# - The loop lists sessions and writes that one file: it never stops the game or anything else.
#   It holds none of the container's output, ends when LinuxGSM's entrypoint ends (it keeps this
#   script's process), and goes with the container, so it never keeps it up or delays a stop.
#
# The game agent's token: the app's variables reach this container too, OPSCREW_GAME_AGENT_TOKEN
# among them, but the token is the agent worker's alone. It leaves the environment as this script
# starts, so LinuxGSM, the game and its mods never inherit it.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -u

unset OPSCREW_GAME_AGENT_TOKEN

root=${OPSCREW_GAME_ROOT:-}
request=$root/opscrew-control/update-request
applied=$root/data/.opscrew-update-applied
linuxgsm=$root/app/entrypoint.sh
alive=$root/data/.opscrew-alive

# LinuxGSM's names (linuxgsm.sh): the game's tmux session is named after its game script, which
# the image names in GAMESERVER (such as `vhserver`), and its socket is `<session>-<id>`, with the
# id in `<session>.uid` in LinuxGSM's data folder, LGSM_DATADIR. The game's user is USER, whom
# LinuxGSM's entrypoint runs the game as.
session=${GAMESERVER:-}
uid_file=$root${LGSM_DATADIR:-/app/lgsm/data}/$session.uid
game_user=${USER:-linuxgsm}

# The characters of a request id, spelled out so no locale's ranges widen them (in three parts:
# one run of all 62 would read as an opaque token to a secret scanner).
upper=ABCDEFGHIJKLMNOPQRSTUVWXYZ
lower=abcdefghijklmnopqrstuvwxyz
digits=0123456789
alnum=$upper$lower$digits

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

# One round of the liveness loop, run as the game's user with $1 the socket's id file, $2 the
# session and $3 the liveness file: LinuxGSM's check, then the write while the session runs.
check_alive='uid=$(cat -- "$1" 2>/dev/null) || exit 0
status=$(TERM=screen tmux -L "$2-$uid" list-sessions -F "#{session_name}" 2>/dev/null | grep -Ecx "^$2")
if [ "${status:-0}" != 0 ]; then printf "alive\n" >"$3"; fi'

# The loop, in the background while this process runs; after the exec below, LinuxGSM's
# entrypoint is this process.
game_pid=$$
while sleep 30 && kill -0 "$game_pid" 2>/dev/null; do
  gosu "$game_user" sh -c "$check_alive" sh "$uid_file" "$session" "$alive"
done </dev/null >/dev/null 2>&1 &

exec /bin/bash "$linuxgsm" "$@"
