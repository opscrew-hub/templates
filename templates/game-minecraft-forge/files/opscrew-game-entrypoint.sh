#!/bin/sh
# OpsCrew's entrypoint for a native Minecraft server on `itzg/minecraft-server`.
#
# Any arguments: a worker's own command (such as the game agent), handed straight to `exec "$@"`.
# Only the exact game agent command keeps `GAMESRV_AGENT_TOKEN`; any other has it unset first. None
# gets `CURSEFORGE_API_KEY`, which is for a CurseForge pack's install step alone.
#
# No arguments: the game. It starts as root only to leave root: the start scripts and the game run
# as the user who owns `/data`, so OpsCrew's config edits, made as the server's deploy user, and the
# game write the same files. A folder that belongs to root (a fresh volume) goes to 1000:1000 first.
# The image's own start script then finds that it isn't root and changes no user or owner itself.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -eu

root=${OPSCREW_GAME_ROOT:-}
agent_bin=$root/opt/opscrew-game-agent/node
agent_script=$root/opt/opscrew-game-agent/opscrew-game-agent.mjs

if [ "$#" -gt 0 ]; then
  if [ "$#" -ne 2 ] || [ "$1" != "$agent_bin" ] || [ "$2" != "$agent_script" ]; then
    unset GAMESRV_AGENT_TOKEN
  fi
  unset CURSEFORGE_API_KEY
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

# The image makes this folder for its own user alone. The game agent runs beside the game as a root
# without rights over others' files, and reads GameSrv's record of the installed mods here, so the
# folder itself opens. What the game, the image and a pack write in it stays closed to others, and so
# do the files with the RCON password, whatever wrote them. The image sets its umask from UMASK.
umask 027
export UMASK=0027
for file in server.properties .rcon-cli.env .rcon-cli.yaml; do
  [ ! -f "$data/$file" ] || chmod o-rwx "$data/$file"
done
chmod a+rx "$data"

# Where the image keeps its RCON settings for the `rcon-cli` command.
export HOME="$data"

# Only the modpack templates set a pack and have this script. It installs the pack, and prints the
# variables that tell the image which mod loader the pack needs. When it refuses the pack, or can't
# run, the start ends here: never a server without the pack's mods.
#
# The step ends with 78 when only the owner can solve it. Docker starts the container again at once,
# and each try asks the pack's source again, so then the start waits before it ends. Not the first
# time in a container: a deploy whose new container ends soon goes back to the release before it.
refused() {
  unset CURSEFORGE_API_KEY
  met=$root/tmp/opscrew-pack-refused
  if [ "$1" -eq 78 ] && [ -e "$met" ]; then
    echo "OpsCrew: the next try is in 10 minutes. Once this is solved, start the server again to go on at once." >&2
    trap 'kill "$!" 2>/dev/null; exit 143' TERM INT
    sleep 600 &
    wait "$!"
  elif [ "$1" -eq 78 ]; then
    echo "OpsCrew: once this is solved, start the server again, or deploy again if the deploy failed." >&2
    touch "$met" || :
  fi
  exit 1
}
pack=$root/opt/opscrew-minecraft/opscrew-minecraft-pack.mjs
if [ -n "${GAMESRV_MODRINTH_PACK+set}${GAMESRV_CURSEFORGE_FILE+set}" ]; then
  loader=$("$agent_bin" "$pack") || refused "$?"
  for line in $loader; do
    export "$line"
  done
fi
# The game and its mods never see the member's key.
unset CURSEFORGE_API_KEY

# Forge's and NeoForge's installer keeps a Minecraft server file it finds, so one whose download was cut
# off (the server was stopped just then) would fail every later start. It's downloaded again instead.
# `unzip` ends with 9 when a file has no end of an archive.
for file in "$data"/libraries/net/minecraft/server/*/server-*.jar; do
  [ -f "$file" ] || continue
  code=0
  unzip -l "$file" >/dev/null 2>&1 || code=$?
  [ "$code" -ne 9 ] || {
    echo "OpsCrew: a Minecraft server file wasn't downloaded completely; it's downloaded again." >&2
    rm -f "$file"
  }
done

exec "$root/opt/gamesrv/mods.sh" start
