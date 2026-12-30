#!/bin/bash
# Minecraft Bedrock, as OpsCrew starts it: installs the game from Mojang, stops in time for a
# snapshot of its `stopped` folder, also while it still starts, and opens the same world again.
kept=/data
command=
settings=(-e EULA=true -e UPDATE_CHECK=0 -e UPDATE_ON_START=false)
. "$(dirname "$0")/../../scripts/containers.sh"
caps=$(awk '/^  capAdd:/ { on = 1; next } on && /^    - / { print $2; next } { on = 0 }' "$here/template.yaml")
[ -n "$caps" ] || { echo "template.yaml has no capAdd"; exit 1; }
for cap in $caps; do settings+=(--cap-add $cap); done

runs() { # seconds: waits until the server says it has started
  local s
  for s in $(seq "$1"); do
    docker exec $id-web grep -rqs 'Server started' /data/log/console && { echo runs; return; }
    [ "$(docker inspect $id-web --format '{{.State.Running}}')" = true ] || { echo ended; return; }
    sleep 1
  done
  echo "not started"
}
world() { files "cat '$kept'/serverfiles/worlds/*/db/CURRENT '$kept'/serverfiles/worlds/*/levelname.txt"; }

app web -d > /dev/null; want "$(runs 1800)" runs "the first start"
stops web
want "$(files "cat $kept/log/console/*.log | grep -c 'Quit correctly'")" 1 "the game's own word that it closed the world"
first=$(world); want "$([ -n "$first" ] && echo yes)" yes "its world is there"
files "rm -f $kept/log/console/*.log"
docker start $id-web > /dev/null; want "$(runs 300)" runs "a second start"
stops web
want "$([ -n "$(world)" ] && echo yes)" yes "the world after it"
docker start $id-web > /dev/null; sleep 8; stops web
finish
