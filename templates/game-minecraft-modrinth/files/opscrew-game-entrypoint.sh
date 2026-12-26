#!/bin/sh
# OpsCrew's entrypoint for a native Minecraft server on `itzg/minecraft-server`.
#
# Worker commands (any arguments):
# - OpsCrew's workers (such as the game agent) run from this same image with their own command
#   arguments and receive no `capAdd` (`docs/guide/game-server-agent.md`).
# - Hand them straight to `exec "$@"` with no `chown` and no `gosu`.
# - Only the exact game agent worker invocation (`/opt/opscrew-game-agent/node`
#   `/opt/opscrew-game-agent/opscrew-game-agent.mjs`, argc 2) keeps `GAMESRV_AGENT_TOKEN`; any
#   other command override (including `node -e ...`) has `GAMESRV_AGENT_TOKEN` unset before
#   `exec "$@"`.
#
# Game start (no arguments):
# - Unsets `GAMESRV_AGENT_TOKEN` so `mods.sh`, the loader installer, the server, and any mod never
#   inherit the agent's token.
# - Runs `/opt/gamesrv/mods.sh start` as the container's user (`root`) without dropping to
#   `minecraft` (`1000:1000`) via `gosu`, because `mods.sh start` ends by `exec`ing
#   `itzg/minecraft-server`'s `/image/scripts/start`, which expects to start as `root`, prepare
#   the environment, and drop to `minecraft` (`1000:1000`) via `gosu` (using `app.capAdd:
#   [SETUID, SETGID]`) before running `PRE_START_SCRIPT` (`/opt/gamesrv/mods.sh` with no arguments)
#   and launching the JVM. Dropping to `minecraft` here would bypass the image's root startup path
#   (unconfirmed in `research.md` section 18.7). `/opt/gamesrv/mods.sh` is owned by `root:root`
#   outside `/data`, so neither the game nor any mod can alter it.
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
  exec "$@"
fi

unset GAMESRV_AGENT_TOKEN

mods=$root/opt/gamesrv/mods.sh

exec "$mods" start
