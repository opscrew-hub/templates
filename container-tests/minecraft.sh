#!/bin/bash
# minecraft.sh <loader>: plans a Minecraft template with the released core for a server and deploys
# its own Compose file to this runner, unchanged. First start until Docker calls it healthy, a ping
# from outside, restart, second release, OpsCrew's own snapshot and restore, a data folder of another
# user, first starts killed at several moments, and a first start on two CPUs.
# T is this folder, CATALOG the catalog under test. No CurseForge key: see `curseforge` below.
set -o pipefail
. "$T/lib.sh"
l=$1 t=game-minecraft-$1 APP=mc-$1; P=$T/run/$APP; DIR=$OPSCREW_APPS_DIR/$APP; C=$APP-app-1; LOG=$T/$t.log
export COMPOSE_PROJECT_NAME=$APP OPSCREW_HOME=$T/home
ok() { echo "ok   $*"; }; bad() { echo "FAIL $*"; }
is() { if [ "$1" = "$2" ]; then ok "$3"; else bad "$3: '$1', not '$2'"; fi; }

plan() {
  set -e; mkdir -p "$P"; "$CATALOG/node_modules/.bin/tsx" "$T/gen.mts" "$CATALOG" $t "$P"
  cd "$P"; git init -q -b main; git remote add origin https://github.com/example/$APP.git
  git config user.name test; git config user.email test@example.com; git add -A; git commit -qm files
  printf 'provider: hetzner\nregion: eu-central\nexpectedMonthlyUsers: <1k\nbudgetMonthly: 60 EUR\nuptime: standard\ndataCriticality: important\n' > ../$APP.answers.yaml
  npx -y opscrew@0.2.17 analyze --no-ai; npx -y opscrew@0.2.17 interview --answers ../$APP.answers.yaml; npx -y opscrew@0.2.17 design
  node "$T/render.mjs" "$P" "$T/run/$t.vars.json" $APP:test "$DIR"
}
mine() { docker exec -u "$(uid)" $C "$@"; } # as the game's user; root has no rights over its files
uid() { docker exec $C stat -c %u /data; }
rcon() { docker exec -u "$(uid)" -e HOME=/data $C rcon-cli "$@" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | head -3; }
block() { rcon "execute if block 0 200 0 minecraft:diamond_block"; }
state() { docker inspect $C --format '{{.State.Status}} {{.State.Health.Status}} restarts {{.RestartCount}}'; }
data() { docker run --rm -v "${1:-${APP}_files}:/d" debian:trixie-slim sh -c "$2"; }
# As the deploy does: healthy within the start period and 90 s, without one restart.
ready() {
  S=$(date +%s)
  while [ $(($(date +%s)-S)) -lt $LIMIT ]; do s=$(state)
    case $s in "running healthy restarts 0") ok "$1: healthy after $(($(date +%s)-S)) s"; return 0;; "running "*" restarts 0") ;; *) break;; esac
    sleep 1; done
  bad "$1: $s after $(($(date +%s)-S)) s"; docker logs --tail 40 $C 2>&1 | cut -c1-250; return 1
}
up() { docker compose up -d --no-deps "$@" app > up.log 2>&1 || { cat up.log; return 1; }; }
ping() { # as a player's game asks the published port
  python3 -I - <<'Y'
import json, socket
v = lambda n: bytes([n]) if n < 128 else bytes([n & 127 | 128]) + v(n >> 7)
p = lambda b: v(len(b)) + b
s = socket.create_connection(("127.0.0.1", 25565), 10); f = s.makefile("rb")
s.sendall(p(b"\0" + v(767) + p(b"localhost") + (25565).to_bytes(2, "big") + b"\1") + p(b"\0"))
def r():
    n = i = 0
    while True:
        b = f.read(1)[0]; n |= (b & 127) << i; i += 7
        if b < 128: return n
r(); r(); d = json.loads(f.read(r())); print("ok   a player's game sees", d["version"]["name"], d["players"]["max"], "places")
Y
  [ $? = 0 ] || bad "no answer on the published port"
}
checks() { # after every start
  is "$(block)" "Test passed" "$1: the block set before is there"
  is "$(mine cat /data/mods/owner.txt)" mine "$1: the owner's own file in mods is there"
  rcon "whitelist list" | grep -q "1 whitelisted" && ok "$1: the whitelist is there" || bad "$1: whitelist: $(rcon 'whitelist list')"
}
access() { # what the game agent, root without rights over others' files, reads: the record, no password
  mine sh -c 'rm -f /data/.opscrew-mods-applied; echo record > /data/.opscrew-mods-applied; chmod 644 /data/.opscrew-mods-applied' # as GameSrv's script leaves it
  is "$(docker exec $APP-agent-1 cat /data/.opscrew-mods-applied 2>&1)" record "$1: the game agent reads the record of the mods"
  for f in server.properties .rcon-cli.env .rcon-cli.yaml; do
    mine test -s /data/$f || { bad "$1: there is no $f"; continue; }
    docker exec $APP-agent-1 cat /data/$f > /dev/null 2>&1 && bad "$1: the game agent can read $f" || ok "$1: $f is closed to it, $(mine stat -c '%a %u' /data/$f)"; done
  is "$(mine stat -c %a /data)" 755 "$1: the data folder's mode"
  echo "files others may read: $(mine sh -c 'find /data -type f -perm -004 | wc -l') of $(mine sh -c 'find /data -type f | wc -l')"; mine sh -c 'find /data -maxdepth 2 -type f -perm -004 | head -12'
}
secrets() { # what the game, and so a mod, can read
  for v in GAMESRV_AGENT_TOKEN CURSEFORGE_API_KEY; do x=$(sed -n "s/^$v=//p" app.env); [ -n "$x" ] || continue
    n=$(docker exec -u "$(uid)" -e $v= $C sh -c "cat /proc/[0-9]*/environ 2>/dev/null | tr '\0' '\n' | grep -c -e '$x'")
    is "$n" "$2" "$v in the game's processes"
    docker logs $C 2>&1 | grep -q -e "$x" && bad "$v in the log" || ok "$v isn't in the log"; done
}
curseforge() { # up to where it needs the member's key, then a start from a finished install's record
  say "no key"; sed -i.bak 's/^CURSEFORGE_API_KEY=.*/CURSEFORGE_API_KEY=/' app.env; up; sleep 15
  docker logs $C 2>&1 | grep "CurseForge pack:" | sort | uniq -c; docker logs $C 2>&1 | grep -q "there is no CurseForge API key" && ok "refused, and says why" || bad "no refusal"
  is "$(state | cut -d" " -f1,3,4)" "running restarts 1" "it ends the first time, then waits for the owner"
  S=$(date +%s); docker stop -t 35 $C > /dev/null; e=$(($(date +%s)-S)); [ $e -lt 10 ] && ok "a stop ends the wait after $e s, exit $(docker inspect $C --format '{{.State.ExitCode}}')" || bad "a stop took $e s"
  mv app.env.bak app.env; docker compose down -v > /dev/null 2>&1
  say "a key CurseForge doesn't know"; up; sleep 15
  docker logs $C 2>&1 | grep "CurseForge pack:" | sort | uniq -c; docker logs $C 2>&1 | grep -q "CurseForge refused the API key" && ok "refused, and says why" || bad "no refusal"
  is "$(state | cut -d" " -f1,3,4)" "running restarts 1" "it ends the first time, then waits for the owner"
  S=$(date +%s); docker stop -t 35 $C > /dev/null; e=$(($(date +%s)-S)); [ $e -lt 10 ] && ok "a stop ends the wait after $e s, exit $(docker inspect $C --format '{{.State.ExitCode}}')" || bad "a stop took $e s"
  docker logs $C 2>&1 | grep -q -e "$(sed -n 's/^CURSEFORGE_API_KEY=//p' app.env)" && bad "the key is in the log" || ok "the key isn't in the log"
  docker kill $C > /dev/null 2>&1; echo "the server's folder after two refusals:"; data '' 'cd /d; find . -mindepth 1 -printf "  %y %s bytes %p\n"; echo "  wanted: $(cat .opscrew-pack/wanted)"' 2>/dev/null
  is "$(data '' 'cd /d; find . -mindepth 1 | grep -vxE "./.opscrew-pack.json|./.opscrew-pack|./.opscrew-pack/wanted" | wc -l' 2>/dev/null)" 0 "only the record and the pack's folder with its marker are in the server's folder"
  docker compose rm -sf app > /dev/null 2>&1
  say "NOT TESTED: the installation itself, which needs a member's key. From here on, a made-up record says it is done, with no mods."
  data '' "printf '%s' '{\"wanted\":\"[\\\"curseforge\\\",\\\"1234567\\\",\\\"FABRIC\\\",\\\"1.21.1\\\"]\",\"lines\":[\"FABRIC_LOADER_VERSION=0.20.1\",\"FABRIC_LAUNCHER_VERSION=1.1.2\"],\"done\":true,\"files\":{}}' > /d/.opscrew-pack.json; chown -R 1000:1000 /d"
}

one() { is "$(docker ps -q --filter "label=com.docker.compose.project=$APP" --filter label=com.docker.compose.service=app | wc -l) $(docker exec $C sh -c 'n=0; for p in /proc/[0-9]*; do case $(cat $p/comm 2>/dev/null) in java) n=$((n+1));; esac; done; echo $n')" "1 1" "$1: one container and one Java process run the world"; }
mods() { # Fabric with a mod from the dashboard's list: added, updated, removed, each a release
  for m in added updated removed; do say "a mod $m"; cp "$T/fabric-mods/$m.sh" "$P/gamesrv-mods.sh"; build /data / > /dev/null || { bad "no image"; return; }
    up --force-recreate; ready "a mod $m" || return; checks "a mod $m"; one "a mod $m"; ping
    is "$(mine sh -c 'ls /data/mods | tr "\n" " "')" "$(case $m in added) echo "lithium-fabric-0.15.3+mc1.21.1.jar ";; updated) echo "lithium-fabric-0.15.4+mc1.21.1.jar ";; esac)owner.txt " "a mod $m: the mods folder"
    is "$(docker exec $APP-agent-1 cat /data/.opscrew-mods-applied)" "$(sed -n "s/^MODS_SHA256='\(.*\)'$/\1/p" "$T/fabric-mods/$m.sh")" "a mod $m: the agent reads which list is applied"
    docker logs $C 2>&1 | grep -aE "Loading [0-9]+ mods|- lithium|GameSrv mods" | cut -c1-160 | head -4; done
  say "a restart with its mods script"; docker compose restart app > /dev/null 2>&1; ready "restart with the script"; one "restart with the script"
}
older() { # a pack for an older Minecraft than the world's is refused, and the set version back starts it
  say "an older Minecraft version"; v=$(sed -n 's/^VERSION=//p' app.env); sed -i.bak 's/^VERSION=.*/VERSION=1.20.6/' app.env; up --force-recreate; sleep 20
  docker logs $C 2>&1 | grep "Modrinth pack:" | cut -c1-330 | sort | uniq -c; docker logs $C 2>&1 | grep -q "last saved by Minecraft $v, and the older 1.20.6" && ok "refused, and says why" || bad "no refusal"
  mv app.env.bak app.env; up --force-recreate; ready "the version set back"; checks "the version set back"
}

test_it() {
  say "$t plan"; (plan) > "$T/plan.log" 2>&1; [ $? = 0 ] || { tail -40 "$T/plan.log"; bad "no plan"; return; }; grep blockers "$T/plan.log"; ok "planned by the released core"
  cd "$DIR"; echo "RCON_PASSWORD=$(openssl rand -hex 12)" >> app.env
  for x in $(grep -E '^(RCON_PASSWORD|GAMESRV_AGENT_TOKEN|CURSEFORGE_API_KEY)=' app.env | cut -d= -f2); do echo "::add-mask::$x"; done
  LIMIT=$(($(sed -n 's/^ *start_period: \([0-9]*\)s$/\1/p' compose.yaml | head -1)+90)); echo "limit $LIMIT s, $(nproc) CPUs, $(grep ^MEMORY app.env)"
  sh companions.sh; S=$(date +%s); build /data / > /dev/null || { bad "no image"; return; }; ok "image built after $(($(date +%s)-S)) s, $(docker image inspect $APP:test --format '{{.Size}}') bytes"
  [ $l != curseforge ] || curseforge
  say "first deploy"; up; ready "first start" || return; ping
  docker compose up -d --no-deps agent > up.log 2>&1 || cat up.log; stats; secrets "" 0
  access 'first start'
  mine test -e /data/.opscrew-pack && bad "the pack's downloads are still there" || ok "no download of a pack is left"
  case $l in modrinth) is "$(docker logs $C 2>&1 | grep -c "Modrinth pack: installed")" 1 "the pack was installed"
    n=$(mine sh -c 'ls /data/mods/*.jar | wc -l'); [ "$n" -gt 0 ] && ok "$n mods of the pack are there" || bad "no mods of the pack"; mine ls /data/mods;; esac
  mine ls -lnd /data /data/world /data/mods /data/server.properties; docker logs $C 2>&1 | grep -iE "Modrinth pack|Loading [0-9]+ mods|loader|Done \(" | cut -c1-200 | head -12
  rcon "forceload add 0 0"; sleep 3; rcon "setblock 0 200 0 minecraft:diamond_block"; rcon "whitelist add jeb_"; docker exec -u "$(uid)" $C sh -c 'mkdir -p /data/mods; echo mine > /data/mods/owner.txt'
  changed=$(mine sh -c 'grep -o "\"config/[^\"]*\"" /data/.opscrew-pack.json 2>/dev/null | head -1 | tr -d \"')
  [ -z "$changed" ] || { docker exec -u "$(uid)" $C sh -c "echo >> '/data/$changed'"; sum=$(mine sha256sum "/data/$changed"); echo "the owner changes $changed"; }
  sleep 3; checks "first start"
  say "restart"; at=$(date -u +%FT%TZ); docker compose restart app > /dev/null 2>&1; ready restart || return; checks restart
  docker logs --since "$at" $C 2>&1 | grep "pack: getting" && bad "the pack was downloaded again" || ok "nothing of a pack was downloaded again"
  say "second release"; { echo "FROM $APP:base"; echo "LABEL second=release"; tail -n +2 "$P.seal"; } | docker build -q -t $APP:test - > /dev/null
  up --force-recreate; ready "second release" || return; checks "second release"; one "second release"; ping; docker compose up -d --no-deps --force-recreate agent > /dev/null 2>&1; access "second release"
  [ $l != modrinth ] || older
  [ -z "$changed" ] || is "$(mine sha256sum "/data/$changed")" "$sum" "the owner's change to $changed stays"
  say "OpsCrew's snapshot, a change, and its restore"; sh snapshot.sh take manual 2>&1 | tail -3; is "${PIPESTATUS[0]}" 0 "snapshot taken"; ready "after the snapshot" || return
  id=$(ls .snapshots | grep -v '\.log$\|\.partial$\|\.taking$' | tail -1); du -sh ".snapshots/$id" 2>/dev/null
  rcon "setblock 0 200 0 minecraft:dirt"; mine rm /data/mods/owner.txt
  echo "$id - $(($(date +%s)+600))" > .restore-snapshot # what `opscrew restore` writes once its owner approves
  sh snapshot.sh restore "$id" 2>&1 | tail -4; is "${PIPESTATUS[0]}" 0 "restored"; ready "after the restore" || { tail -20 .snapshots/snapshot.log; return; }; checks "after the restore"; access "after the restore"
  say "agent"; docker inspect $APP-agent-1 --format '{{.State.Status}} restarts {{.RestartCount}}'; docker logs $APP-agent-1 2>&1 | cut -c1-200 | sort | uniq -c | sort -rn | head -4
  [ $l != fabric ] || mods
  say "the data folder belongs to another user, 1002"; docker compose down > /dev/null 2>&1; data '' 'chown -R 1002:1002 /d'; up; ready "as user 1002" && { is "$(docker exec $C sh -c 'stat -c %u /proc/1')" 1002 "the game runs as 1002"; checks "as user 1002"; is "$(data '' 'find /d ! -user 1002 | wc -l')" 0 "every file is 1002's"; }
  say "denied or failed lines"; docker logs $C 2>&1 | grep -i "denied\|not permitted\|exception\|error" | cut -c1-200 | sort | uniq -c | sort -rn | head -8
  [ $l != curseforge ] || return 0
  say "first starts killed, each started again"
  for s in 3 8 15 25 45; do docker compose down -v > /dev/null 2>&1; up; sleep $s; docker kill $C > /dev/null; echo "killed after $s s with $(data '' 'ls -A /d | wc -l') entries"; docker start $C > /dev/null; ready "started again after a kill at $s s"; done
  say "a first start on two CPUs"; docker compose down -v > /dev/null 2>&1; printf 'services:\n  app:\n    cpus: 2\n' > compose.override.yaml; up; docker inspect $C --format '{{.HostConfig.NanoCpus}}'; ready "first start, two CPUs"
}
test_it 2>&1 | tee "$LOG"; echo "$t end"
echo; echo "$(grep -c '^ok' "$LOG") checks passed"; if grep -E '^FAIL|^Traceback|Error response from daemon' "$LOG"; then exit 1; fi
[ "$(grep -c 'healthy after' "$LOG")" -ge 6 ] || { echo "it didn't reach its end"; exit 1; }
