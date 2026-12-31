#!/bin/sh
# OpsCrew's entrypoint for a native tModLoader server.
#
# Any arguments: a worker's own command (such as the game agent), handed straight to `exec "$@"`.
# Only the exact game agent command keeps `GAMESRV_AGENT_TOKEN`; any other has it unset first. None
# gets the password.
#
# No arguments: the game. It starts as root only to leave root: the game runs as the user who owns
# `/data`, so OpsCrew's config edits, made as the server's deploy user, and the game write the same
# files. A folder that belongs to root (a fresh volume) goes to 1000:1000 first.
#
# Players need a password to join: TML_SERVER_PASSWORD, or the one the owner set as `password` in
# serverconfig.txt. The server doesn't start without one. The game gets it in a copy of the settings
# file outside `/data`, for its own user only: tModLoader writes its start options to its log, and a
# list of the container's processes shows them.
#
# Before the game starts, GameSrv's mod install script puts the mods it pinned in place
# (/opt/gamesrv/mods.sh, which the image bakes in from the repository's gamesrv-mods.sh). When it
# fails, the game doesn't start: it says why, and from the second time on it waits 10 minutes.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -eu

root=${OPSCREW_GAME_ROOT:-}
agent_bin=$root/opt/opscrew-game-agent/node
agent_script=$root/opt/opscrew-game-agent/opscrew-game-agent.mjs

if [ "$#" -gt 0 ]; then
  unset TML_SERVER_PASSWORD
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

workshop=$data/steamapps/workshop
mkdir -p "$data/Worlds" "$data/Mods" "$data/tModLoader-Logs" "$workshop"

# The first start writes the settings file; after that it is the server owner's and is never
# written here. It can hold the server's password, so only the game's user and group read it.
config=$data/serverconfig.txt
if [ ! -e "$config" ] && [ ! -L "$config" ]; then
  rm -f "$config.new"
  (
    umask 027
    cat > "$config.new" << EOF
world=$data/Worlds/world.wld
worldname=world
autocreate=${WORLD_SIZE:-2}
difficulty=${WORLD_DIFFICULTY:-0}
worldpath=$data/Worlds
port=7777
maxplayers=8
password=
motd=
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

# The game's own reading of the file: a line ends at a line feed, a carriage return or both; the key
# begins the line, in any case (`Password=`); and an empty value counts for nothing.
key='^[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]='
lines() { LC_ALL=C tr '\r' '\n' < "$config"; }

copy=$root/tmp/opscrew-serverconfig.txt
rm -f "$copy"
settings=$config
if [ -z "$(lines | LC_ALL=C sed -n "s/$key//p" | LC_ALL=C tr -d '[:space:]')" ]; then
  password=${TML_SERVER_PASSWORD:-}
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
    printf 'OpsCrew: %s\n' "the server doesn't start: the password players type to join (TML_SERVER_PASSWORD) $problem. Set it in the project's secrets, then deploy again." >&2
    exit 1
  fi
  settings=$copy
  (
    umask 077
    lines | LC_ALL=C sed "/$key/d" > "$settings"
    printf '\npassword=%s\n' "$password" >> "$settings"
  )
fi
unset TML_SERVER_PASSWORD

# Docker starts the container again at once, and each try asks Steam again, which limits a server that
# asks too often. So a start whose mods couldn't be installed waits before it ends. Not the first time
# in a container: a deploy whose new container ends soon goes back to the release before it.
met=$root/tmp/opscrew-mods-failed
if ! "$root/opt/gamesrv/mods.sh"; then
  printf 'OpsCrew: %s\n' "the server doesn't start, because its mods couldn't be installed; the line above says why." >&2
  if [ -e "$met" ]; then
    echo "OpsCrew: the next try is in 10 minutes. Once this is solved, start the server again to go on at once." >&2
    trap 'kill "$!" 2>/dev/null; exit 143' TERM INT
    sleep 600 &
    wait "$!"
  else
    echo "OpsCrew: once this is solved, start the server again, or deploy again if the deploy failed." >&2
    touch "$met" || :
  fi
  exit 1
fi
rm -f "$met"

# tModLoader finds its libraries through the folder it is started in. It reads its console from the
# container's input, and saves the world before it ends when Docker stops the container (TERM).
cd "$root/opt/tmodloader"
export HOME="$data" DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_EnableDiagnostics=0
export LD_LIBRARY_PATH="$root/opt/tmodloader/Libraries/Native/Linux"
exec dotnet tModLoader.dll -server -config "$settings" -tmlsavedirectory "$data" \
  -steamworkshopfolder "$workshop" -nosteam -noupnp
