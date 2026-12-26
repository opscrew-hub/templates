#!/bin/bash
# Terraria (docker-native): first start, restart, stop with a saved world, a real 1.4.4.9 -> 1.4.6.2
# upgrade over an old world, legacy layout refusal, and a wrong checksum refused.
kept=/data
command=
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"

clean_all() {
  local extra left
  left=$(docker ps -aq --filter "name=^$id-")
  [ -z "$left" ] || docker rm -f -v $left > /dev/null 2>&1
  docker volume rm "$id-old" "$id-legacy" > /dev/null 2>&1
  docker rmi "$id-old" "$id-bad" > /dev/null 2>&1
  clean
  extra=$(
    docker volume ls --format 'volume {{.Name}}' | grep -x -e "volume $id-old" -e "volume $id-legacy"
    docker image ls --format 'image {{.Repository}}' | grep -x -e "image $id-old" -e "image $id-bad"
  )
  [ -z "$extra" ] || { printf 'Could not remove:\n%s\n' "$extra"; exit 1; }
}
trap clean_all EXIT

join=$(made)
dummy=$(made)
caps=(--cap-add CHOWN --cap-add SETUID --cap-add SETGID)
settings=(
  -e WORLD_NAME="Test World"
  -e WORLD_SIZE=1
  -e WORLD_DIFFICULTY=0
  -e MAX_PLAYERS=8
  -e MOTD="Welcome to Terraria"
  -e TERRARIA_SERVER_PASSWORD="$join"
)

wait_started() { # container name, max seconds
  local name=$1 max=$2 s
  for s in $(seq "$max"); do
    if docker logs "$id-$name" 2>&1 | grep -qF "Server started"; then
      echo started
      return 0
    fi
    if [ "$(docker inspect -f '{{.State.Running}}' "$id-$name" 2>/dev/null || echo false)" != "true" ]; then
      echo exited
      return 1
    fi
    sleep 1
  done
  echo timeout
  return 1
}

# 1. First start: creates world, serverconfig.txt, and banlist.txt as a non-root user, listens on
#    TCP 7777, takes `say` on stdin, and keeps the password out of logs, `/proc` cmdlines, and `/data`.
#    The game's own process doesn't have the game agent's token.
app first -d -i "${caps[@]}" -e GAMESRV_AGENT_TOKEN="$dummy" > /dev/null
want "$(wait_started first 120)" started "first start reaches Server started"
want "$(docker exec "$id-first" sh -c 'for p in /proc/[0-9]*; do tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "TerrariaServer.bin.x86_64" || continue; uid=$(awk "/^Uid:/ { print \$2 }" "$p/status"); [ "$uid" -gt 0 ] && echo nonroot || echo root; break; done')" nonroot "runs as an ordinary non-root user"
# Read as the game's user: only it may read its processes' environment here. HOME shows it was read.
want "$(docker exec -u 1000:1000 "$id-first" sh -c 'for p in /proc/[0-9]*; do tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^[^ ]*TerrariaServer.bin.x86_64" || continue; tr "\0" "\n" < "$p/environ" | sed -n -e "s/^HOME=.*/read/p" -e "s/^GAMESRV_AGENT_TOKEN=.*/token/p"; break; done')" read "the game's process doesn't have the agent's token"
want "$(docker exec "$id-first" sh -c 'for p in /proc/[0-9]*; do tr "\0" " " < "$p/cmdline" 2>/dev/null; echo; done' | grep -cF "$join" || true)" 0 "join password absent from process command lines"
want "$(docker logs "$id-first" 2>&1 | grep -cF "$join" || true)" 0 "join password absent from container logs"
want "$(docker exec -u 1000:1000 "$id-first" sh -c 'cat /data/serverconfig.txt' | grep -cF "$join" || true)" 0 "join password absent from /data/serverconfig.txt"
want "$(docker exec "$id-first" sh -c "awk '\$2 ~ /:1E61\$/ && \$4 == \"0A\" { c++ } END { print c+0 }' /proc/net/tcp")" 1 "listens on TCP 7777"
want "$(docker exec -u 1000:1000 "$id-first" sh -c '[ -f /data/Worlds/world.wld ] && [ -f /data/serverconfig.txt ] && [ -f /data/banlist.txt ] && echo ok')" ok "world, serverconfig.txt, and banlist.txt on volume"
# OpsCrew's `attach` console writes lines to container stdin across multiple attaches.
(printf 'say first-console-line\n'; sleep 1) | timeout 3 docker attach --sig-proxy=false "$id-first" > /dev/null 2>&1 || true
(printf 'say second-console-line\n'; sleep 1) | timeout 3 docker attach --sig-proxy=false "$id-first" > /dev/null 2>&1 || true
want "$(docker logs "$id-first" 2>&1 | grep -cF '<Server> first-console-line' || true)" 1 "console attach delivers first say command"
want "$(docker logs "$id-first" 2>&1 | grep -cF '<Server> second-console-line' || true)" 1 "console attach delivers second say command"

# 2. Stop with a saved world: SIGTERM sends `exit`, prints "Saving before exit...", exits 0, and
#    updates the world + backup on the volume.
before_hash=$(docker exec -u 1000:1000 "$id-first" sha256sum /data/Worlds/world.wld | awk '{print $1}')
docker stop -t 30 "$id-first" > /dev/null
want "$(docker inspect -f '{{.State.ExitCode}}' "$id-first")" 0 "stop exits cleanly with code 0"
want "$(docker logs "$id-first" 2>&1 | grep -cF 'Saving before exit...' || true)" 1 "stop saves world before exit"
docker rm -f "$id-first" > /dev/null
want "$(app check --rm -u 1000:1000 --entrypoint sh -- -c '[ -f /data/Worlds/world.wld ] && [ -f /data/Worlds/world.wld.bak ] && echo saved' 2> /dev/null)" saved "world and .bak kept on volume after stop"
after_hash=$(app hash --rm -u 1000:1000 --entrypoint sh -- -c 'sha256sum /data/Worlds/world.wld' 2> /dev/null | awk '{print $1}')
want "$([ -n "$after_hash" ] && [ "$before_hash" != "$after_hash" ] && echo updated || echo same)" updated "world file saved on stop"

# 3. Restart: reuses existing world and serverconfig.txt without recreating the world.
app second -d -i "${caps[@]}" -e WORLD_SIZE=3 -e MOTD="Should not overwrite" > /dev/null
want "$(wait_started second 60)" started "restart loads existing world"
want "$(docker logs "$id-second" 2>&1 | grep -cF 'Creating world' || true)" 0 "restart does not recreate the world"
want "$(docker exec -u 1000:1000 "$id-second" grep -cF 'motd=Welcome to Terraria' /data/serverconfig.txt)" 1 "restart keeps existing serverconfig.txt"
docker stop -t 30 "$id-second" > /dev/null
want "$(docker inspect -f '{{.State.ExitCode}}' "$id-second")" 0 "restart stop exits cleanly with code 0"
docker rm -f "$id-second" > /dev/null

# 4. New version over an old world: create a world with Re-Logic's earlier 1.4.4.9 release
#    (terraria-server-1449.zip), then start this 1.4.6.2 image over that volume.
mkdir -p "$work/old"
cp "$work/Dockerfile" "$work/opscrew-game-agent.mjs" "$work/opscrew-game-entrypoint.sh" "$work/old/"
sed -i \
  -e 's/terraria-server-1462\.zip/terraria-server-1449.zip/g' \
  -e 's/51a1f96c9f2c781cfaa28bd2467d4d11427fad3da90c3e6d21984ba6278deb80/324fb9b3d3a59324cb5d96154f4fbc41c8f2d926f9bb2da1702f0230bd1b88d6/g' \
  -e 's|1462/Linux|1449/Linux|g' \
  "$work/old/Dockerfile"
docker build -q -t "$id-old" "$work/old" > /dev/null || { echo "FAIL 1.4.4.9 image build"; failed=1; }
docker volume create "$id-old" > /dev/null
docker run -d -i --name "$id-v1449" --network "$id" --cap-drop ALL --security-opt no-new-privileges \
  "${caps[@]}" -v "$id-old:$kept" "${settings[@]}" "$id-old" > /dev/null
want "$(wait_started v1449 120)" started "1.4.4.9 creates an older world"
want "$(docker logs "$id-v1449" 2>&1 | grep -qF 'Terraria Server v1.4.4.9' && echo yes || echo no)" yes "older server reports v1.4.4.9"
docker stop -t 30 "$id-v1449" > /dev/null
want "$(docker inspect -f '{{.State.ExitCode}}' "$id-v1449")" 0 "1.4.4.9 stops cleanly saving world"
docker rm -f "$id-v1449" > /dev/null

docker run -d -i --name "$id-upgraded" --network "$id" --cap-drop ALL --security-opt no-new-privileges \
  "${caps[@]}" -v "$id-old:$kept" "${settings[@]}" "$id" > /dev/null
want "$(wait_started upgraded 60)" started "1.4.6.2 starts cleanly over the 1.4.4.9 world"
want "$(docker logs "$id-upgraded" 2>&1 | grep -qF 'Terraria Server v1.4.6.2' && echo yes || echo no)" yes "upgraded server reports v1.4.6.2"
want "$(docker logs "$id-upgraded" 2>&1 | grep -cF 'Creating world' || true)" 0 "upgraded server keeps the 1.4.4.9 world"
docker stop -t 30 "$id-upgraded" > /dev/null
want "$(docker inspect -f '{{.State.ExitCode}}' "$id-upgraded")" 0 "upgraded container stops cleanly saving world"
want "$(docker logs "$id-upgraded" 2>&1 | grep -cF 'Saving before exit...' || true)" 1 "upgraded container saves world before exit"
docker rm -f "$id-upgraded" > /dev/null
docker volume rm "$id-old" > /dev/null 2>&1 || true
docker rmi "$id-old" > /dev/null 2>&1 || true

# 5. Legacy upgrade guard: an older LinuxGSM world in `/data/.local/share/Terraria/Worlds` without
#    `serverconfig.txt` is refused so the world cannot be hidden or lost.
docker volume create "$id-legacy" > /dev/null
docker run --rm --cap-drop ALL --security-opt no-new-privileges "${caps[@]}" -v "$id-legacy:$kept" \
  --entrypoint sh "$id" -c 'mkdir -p /data/.local/share/Terraria/Worlds && echo old > /data/.local/share/Terraria/Worlds/legacy.wld && chown -R 1000:1000 /data'
docker run --rm --name "$id-legacy" --network "$id" --cap-drop ALL --security-opt no-new-privileges \
  "${caps[@]}" -v "$id-legacy:$kept" "${settings[@]}" "$id" > "$work/legacy.log" 2>&1
want "exit $?, $(grep -qF 'existing world' "$work/legacy.log" && echo refused || echo other)" "exit 1, refused" "legacy world layout refused before creating a new world"
want "$(docker run --rm -u 1000:1000 -v "$id-legacy:$kept" --entrypoint sh "$id" -c '[ ! -e /data/serverconfig.txt ] && [ -f /data/.local/share/Terraria/Worlds/legacy.wld ] && echo preserved')" preserved "legacy world untouched"
docker volume rm "$id-legacy" > /dev/null 2>&1 || true

# 6. Wrong checksum refused: tampering with the pinned SHA-256 fails docker build before unpacking.
mkdir -p "$work/badhash"
cp "$work/Dockerfile" "$work/opscrew-game-agent.mjs" "$work/opscrew-game-entrypoint.sh" "$work/badhash/"
sed -i 's/51a1f96c9f2c781cfaa28bd2467d4d11427fad3da90c3e6d21984ba6278deb80/0000000000000000000000000000000000000000000000000000000000000000/' "$work/badhash/Dockerfile"
if docker build --no-cache --progress=plain -t "$id-bad" "$work/badhash" > "$work/badhash.log" 2>&1; then
  docker rmi "$id-bad" > /dev/null 2>&1 || true
  want "built" "refused" "wrong checksum refused"
else
  want "$(grep -qF 'did NOT match' "$work/badhash.log" && echo refused || echo other)" refused "wrong checksum refused before unpacking"
fi

finish
