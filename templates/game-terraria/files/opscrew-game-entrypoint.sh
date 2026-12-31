#!/bin/sh
# OpsCrew's entrypoint for a native Terraria dedicated server.
#
# Any arguments: a worker's own command (such as the game agent), handed straight to `exec "$@"`.
# Only the exact game agent command keeps `GAMESRV_AGENT_TOKEN`; any other has it unset first. None
# gets the join password.
#
# No arguments: the game. It starts as root only to leave root: the game runs as the user who owns
# `/data`, so OpsCrew's settings edits, made as the server's deploy user, and the game write the
# same files. A folder that belongs to root (a fresh volume) goes to 1000:1000 first.
#
# Players need a password to join: TERRARIA_SERVER_PASSWORD, or the one the owner set as `password`
# in serverconfig.txt. The server doesn't start without one. The game gets it in a `0600` copy of
# the settings file outside `/data`, so OpsCrew never writes it to a log, a command line, or a
# generated file.
#
# Stopping: Re-Logic's Linux binary terminates without saving on SIGTERM, so this script forwards
# container stdin (for OpsCrew's `attach` console) into a FIFO and traps TERM/INT to send `exit`,
# waiting for the server to save its world and exit cleanly.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -eu

root=${OPSCREW_GAME_ROOT:-}
agent_bin=$root/opt/opscrew-game-agent/node
agent_script=$root/opt/opscrew-game-agent/opscrew-game-agent.mjs

if [ "$#" -gt 0 ]; then
  unset TERRARIA_SERVER_PASSWORD
  if [ "$#" -ne 2 ] || [ "$1" != "$agent_bin" ] || [ "$2" != "$agent_script" ]; then
    unset GAMESRV_AGENT_TOKEN
  fi
  exec "$@"
fi

unset GAMESRV_AGENT_TOKEN

data=$root/data

if [ "$(id -u)" -eq 0 ]; then
  if [ "$(stat -c %u "$data")" -eq 0 ]; then
    chown 1000:1000 "$data"
  fi
  # This same script again, now as the game's user.
  exec setpriv --reuid="$(stat -c %u "$data")" --regid="$(stat -c %g "$data")" --clear-groups "$0"
fi

fail() {
  printf 'OpsCrew: %s\n' "$1" >&2
  exit 1
}

has_wld() {
  [ -d "$1" ] || return 1
  for f in "$1"/*.wld; do
    [ -e "$f" ] && return 0
  done
  return 1
}

config=$data/serverconfig.txt

# Refuse an upgrade over an older layout or unconfigured world so no existing world is hidden or
# overwritten by autocreate.
if [ ! -e "$config" ] && [ ! -L "$config" ]; then
  if has_wld "$data/.local/share/Terraria/Worlds" \
    || has_wld "$data/serverfiles" \
    || [ -e "$data/serverfiles/terrariaserver.txt" ]; then
    fail "found an older Terraria layout or existing world in /data (.local/share/Terraria/Worlds or serverfiles) without /data/serverconfig.txt. Move your .wld file to /data/Worlds/world.wld (or create /data/serverconfig.txt pointing to it) and remove serverfiles before starting again."
  fi
  if [ ! -e "$data/Worlds/world.wld" ] && has_wld "$data/Worlds"; then
    fail "found an existing world in /data/Worlds without /data/serverconfig.txt or world.wld. Rename your world to /data/Worlds/world.wld or create /data/serverconfig.txt pointing to it before starting again."
  fi
fi

mkdir -p "$data/Worlds"

# The first start writes the settings file; after that it is the server owner's and is never
# written here. It can hold the server's password, so only the game's user and group read it.
if [ ! -e "$config" ] && [ ! -L "$config" ]; then
  world_name=${WORLD_NAME:-Terraria}
  world_size=${WORLD_SIZE:-2}
  world_difficulty=${WORLD_DIFFICULTY:-0}
  max_players=${MAX_PLAYERS:-8}
  motd=${MOTD:-}

  nl='
'
  cr=$(printf '\r')
  case $world_name in
    *"$nl"* | *"$cr"*) fail "WORLD_NAME must be a single line." ;;
  esac
  case $motd in
    *"$nl"* | *"$cr"*) fail "MOTD must be a single line." ;;
  esac
  case $world_size in
    1 | 2 | 3) ;;
    *) fail "WORLD_SIZE must be 1 (small), 2 (medium), or 3 (large)." ;;
  esac
  case $world_difficulty in
    0 | 1 | 2 | 3) ;;
    *) fail "WORLD_DIFFICULTY must be 0 (classic), 1 (expert), 2 (master), or 3 (journey)." ;;
  esac
  case $max_players in
    "" | *[!0-9]* | ????*) fail "MAX_PLAYERS must be a whole number from 1 to 255." ;;
  esac
  if [ "$max_players" -lt 1 ] || [ "$max_players" -gt 255 ]; then
    fail "MAX_PLAYERS must be a whole number from 1 to 255."
  fi

  rm -f "$config.new"
  (
    umask 027
    cat > "$config.new" << EOF
world=$data/Worlds/world.wld
worldname=$world_name
autocreate=$world_size
difficulty=$world_difficulty
worldpath=$data/Worlds
port=7777
maxplayers=$max_players
password=
motd=$motd
secure=1
language=en-US
upnp=0
npcstream=60
priority=1
banlist=$data/banlist.txt
EOF
  )
  mv "$config.new" "$config"
fi

if [ ! -e "$data/banlist.txt" ] && [ ! -L "$data/banlist.txt" ]; then
  (
    umask 027
    : > "$data/banlist.txt"
  )
fi

# The game's own reading of the file: a line ends at a line feed, a carriage return or both; the key
# begins the line, in any case (`Password=`); and an empty value counts for nothing.
key='^[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]='
lines() { LC_ALL=C tr '\r' '\n' < "$config"; }

copy=$root/tmp/opscrew-serverconfig.txt
rm -f "$copy"
settings=$config
if [ -z "$(lines | LC_ALL=C sed -n "s/$key//p" | LC_ALL=C tr -d '[:space:]')" ]; then
  password=${TERRARIA_SERVER_PASSWORD:-}
  problem=$(
    LC_ALL=C
    case $password in
      "") echo "isn't set" ;;
      -* | *[![:graph:]]*) echo "has a space or another character that can't be used, or begins with '-'" ;;
      ?????*) ;;
      *) echo "is shorter than 5 characters" ;;
    esac
  )
  if [ -n "$problem" ]; then
    fail "the server doesn't start: the password players type to join (TERRARIA_SERVER_PASSWORD) $problem. Set it in the project's secrets, then deploy again."
  fi
  settings=$copy
  (
    umask 077
    lines | LC_ALL=C sed "/$key/d" > "$settings"
    printf '\npassword=%s\n' "$password" >> "$settings"
  )
fi
unset TERRARIA_SERVER_PASSWORD

fifo=$root/tmp/opscrew-console.in
rm -f "$fifo"
(
  umask 077
  mkfifo "$fifo"
)
exec 3<>"$fifo"
exec 4<&0

# Forward container stdin (for OpsCrew's `attach` console) into the FIFO.
cat <&4 >&3 &
fwd=$!
exec 4<&-

stopping=0
stop_server() {
  if [ "$stopping" -eq 0 ]; then
    stopping=1
    printf 'exit\n' >&3 2>/dev/null || true
  fi
}
trap stop_server TERM INT

cd "$root/opt/terraria"
export HOME="$data" MONO_IOMAP=all
./TerrariaServer.bin.x86_64 -config "$settings" -noupnp <&3 &
server=$!

# A signal ends `wait` with 143 or 130 while the server still saves, or has just ended: wait again for
# the server's own status. 127 says that `wait` gave that status before.
rc=127
running=1
while [ "$running" -eq 1 ]; do
  kill -0 "$server" 2>/dev/null || running=0
  wait "$server" && status=0 || status=$?
  [ "$status" -eq 127 ] || rc=$status
  if [ "$stopping" -eq 0 ] || [ "$rc" -le 128 ]; then
    break
  fi
done

kill "$fwd" 2>/dev/null || true
wait "$fwd" 2>/dev/null || true
exec 3>&-
rm -f "$fifo" "$copy"
exit "$rc"
