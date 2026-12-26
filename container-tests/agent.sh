#!/bin/bash
# agent.sh <template>: whether the game agent of a template offered today can read the game's data.
# T is this folder, CATALOG the catalog under test.
set -o pipefail
. "$T/lib.sh"
t=$1 l=$1 APP=ga-$1; P=$T/run/$APP; DIR=$OPSCREW_APPS_DIR/$APP; C=$APP-app-1; A=$APP-agent-1; LOG=$T/$t.log
export COMPOSE_PROJECT_NAME=$APP OPSCREW_HOME=$T/home
eval "$(sed -n '/^plan() {/,/^}/p' "$T/minecraft.sh")"
ok() { echo "ok   $*"; }; bad() { echo "FAIL $*"; }
test_it() {
  say "$t"; (plan) > "$T/plan.log" 2>&1; [ $? = 0 ] || { tail -40 "$T/plan.log"; bad "no plan"; return; }; ok "planned by the released core"
  cd "$DIR"; for x in $(grep -E '^[A-Z_]*(PASSWORD|TOKEN)=' app.env | cut -d= -f2); do echo "::add-mask::$x"; done
  sh companions.sh; build /data / > /dev/null || { bad "no image"; return; }
  docker compose up -d --no-deps app 2>&1 | tail -1; docker compose up -d --no-deps agent 2>&1 | tail -1
  S=$(date +%s); until docker exec -u 1000 $C test -s /data/.opscrew-alive; do [ $(($(date +%s)-S)) -lt 900 ] || { bad "the game isn't up after 900 s"; docker logs --tail 30 $C 2>&1 | cut -c1-200; return; }; sleep 5; done
  ok "the game is up after $(($(date +%s)-S)) s"; docker exec -u 1000 $C sh -c 'stat -c "%a %u:%g %n" /data /data/.opscrew-alive /data/log /data/log/console /data/log/console/* /data/serverfiles /data/serverfiles/server.properties 2>/dev/null'
  docker exec $A sh -c 'id; grep CapEff /proc/1/status'
  for f in .opscrew-alive 'log/console/*'; do docker exec $A sh -c "cat /data/$f | head -c 1 | wc -c" 2>&1 | grep -qx 1 && ok "the game agent reads $f" || bad "the game agent can't read $f"; done
  docker exec $A sh -c 'cat /data/serverfiles/server.properties > /dev/null 2>&1' && echo "note: the game agent can read server.properties" || echo "note: the game agent can't read server.properties"
  docker logs $A 2>&1 | cut -c1-200 | sort | uniq -c | head -5; say "$t end"
}
test_it 2>&1 | tee "$LOG"; if grep -E '^FAIL|Error response from daemon' "$LOG"; then exit 1; fi; grep -q "$t end$" "$LOG"
