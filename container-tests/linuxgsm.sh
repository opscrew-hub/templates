#!/bin/bash
# linuxgsm.sh <template>: plans a LinuxGSM game with the released core for a server and deploys its
# own Compose file to this runner, unchanged: first start, an answer from outside, restart, second
# release, what the game agent reads, and (CAPS=1) what happens without each capability.
# T is this folder, CATALOG the catalog under test.
set -o pipefail
. "$T/lib.sh"
t=$1 APP=lg-$1; P=$T/run/$APP; DIR=$OPSCREW_APPS_DIR/$APP; C=$APP-app-1; A=$APP-agent-1; LOG=$T/$t.log
export COMPOSE_PROJECT_NAME=$APP OPSCREW_HOME=$T/home
eval "$(sed -n '/^plan() {/,/^}/p;/^ping() {/,/^}/p' "$T/minecraft.sh")"
ok() { echo "ok   $*"; }; bad() { echo "FAIL $*"; }
query() { # Steam's server query, or Bedrock's own ping, as a player's game sends it
  python3 -I - "$1" "$2" <<'Y'
import socket, sys, time
kind, port = sys.argv[1], int(sys.argv[2]); info = b"\xff\xff\xff\xffTSource Engine Query\0"
magic = bytes.fromhex("00ffff00fefefefefdfdfdfd12345678")
end = time.time() + 240
while time.time() < end:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(5)
    try:
        if kind == "bedrock":
            s.sendto(b"\1" + bytes(8) + magic + bytes(8), ("127.0.0.1", port)); d = s.recv(2048)
            print("ok   answers from outside:", d[35:].decode(errors="replace").split(";")[:4]); sys.exit(0)
        s.sendto(info, ("127.0.0.1", port)); d = s.recv(2048)
        if d[4:5] == b"A": s.sendto(info + d[5:9], ("127.0.0.1", port)); d = s.recv(2048)
        if d[4:5] == b"I": print("ok   answers from outside:", d[6:].split(b"\0")[:4]); sys.exit(0)
    except OSError: time.sleep(5)
sys.exit(1)
Y
  [ $? = 0 ] || bad "no answer on port $2"
}
answers() {
  case $t in
  game-mc | game-pmc) for i in $(seq 1 40); do (ping) > ping.log 2>&1; grep '^ok' ping.log && return; sleep 5; done; tail -2 ping.log; bad "no answer on the published port";;
  game-vh) query steam 2457;; game-mcb) bedrock;;
  game-fivem) echo "note: FXServer needs a real Cfx.re key, so it isn't asked";; esac
}
IP=$(hostname -I | cut -d' ' -f1); F=/data/serverfiles/server.properties
address() { docker exec -u 1000 $C sed -n 's/^server-public-ip=//p' $F; }
bedrock() { # the runner's public address isn't reachable, so the join uses one the owner sets
  docker exec -u 1000 $C grep -E '^server-(ip|port|public-ip|udp-ports)=' $F | sed 's/\(public-ip=[0-9]*\).*/\1.…/'
  docker exec $C sh -c 'cat /proc/net/tcp /proc/net/tcp6 | grep -c ":4ABC .* 0A "; cat /proc/net/udp /proc/net/udp6 | grep -c ":4ABC "' | tr '\n' ' '; echo "listeners on 19132, TCP and UDP"
  [ -d "$T/venv" ] || { python3 -m venv "$T/venv" && "$T/venv/bin/pip" -q install aiortc; }
  for i in 1 2 3 4 5 6; do curl -fsS -m 5 "http://$IP:19132/v1/join" > /dev/null 2>&1 && break; sleep 10; done
  mark=/data/.opscrew-public-ip; N=$((${N:-0}+1))
  if [ $N -le 2 ]; then
    seen=$(docker exec $C sed -n 's/^{"ip":"\([^"]*\)".*/\1/p' /app/lgsm/tmp/publicip.json)
    [ -n "$seen" ] && [ "$(address)" = "$seen" ] && ok "server-public-ip is the address LinuxGSM looked up" || bad "server-public-ip isn't the address LinuxGSM looked up"
    curl -fsS -m 5 "http://$IP:19132/v1/join" && ok "answers from outside" || bad "no answer on TCP 19132"
    if [ $N = 1 ]; then # as if the step had written it before the server moved, the lookup's answer included
      docker exec -u 1000 $C sh -c "sed -i 's/^server-public-ip=.*/server-public-ip=203.0.113.9/' $F; echo 203.0.113.9 > $mark; sed -i 's/\"ip\":\"[^\"]*\"/\"ip\":\"203.0.113.9\"/' /app/lgsm/tmp/publicip.json; cat /app/lgsm/tmp/publicip.json | cut -c1-30"; echo "now an old address: $(address)"
    else docker exec -u 1000 $C sed -i "s/^server-public-ip=.*/server-public-ip=$IP/; s/^online-mode=.*/online-mode=false/" $F; fi; return # no sign-in: the test's client has no Microsoft account
  fi
  [ "$(address)" = "$IP" ] && ok "the owner's address stays" || bad "the owner's address was replaced"
  for i in 1 2; do "$T/venv/bin/python" -I "$T/bedrock-join.py" "$IP" -id | tee join.log; grep -q "^RESULT connected" join.log && ok "joins from outside, over UDP" || bad "no join from outside"; done
}
alive() { # <what> <since>: LinuxGSM's own check saw the game run after <since>, without a restart
  S=$(date +%s)
  while [ $(($(date +%s)-S)) -lt 1200 ]; do
    n=$(docker inspect $C --format '{{.State.Status}} {{.RestartCount}}')
    # A first start whose download failed starts over by itself; twice is allowed here.
    case $n in "running 0") ;; *" 0" | *" 1" | *" 2") [ "$1" = "first start" ] || break;; *) break;; esac
    m=$(docker exec -u 1000 $C stat -c %Y /data/.opscrew-alive 2>/dev/null || echo 0)
    [ "$m" -lt "$2" ] || { ok "$1: the game runs, seen after $(($(date +%s)-S)) s, restarts ${n##* }"; return 0; }; sleep 3; done
  bad "$1: not running after $(($(date +%s)-S)) s: $(docker inspect $C --format '{{.State.Status}} exit {{.State.ExitCode}} restarts {{.RestartCount}}')"; docker logs --tail 40 $C 2>&1 | cut -c1-200; return 1
}
who() { # the game's processes and their capabilities
  docker exec $C sh -c 'for p in /proc/[0-9]*; do u=$(sed -n "s/^Uid:\t\([0-9]*\).*/\1/p" $p/status 2>/dev/null); [ -z "$u" ] || echo "uid $u caps $(sed -n "s/^CapEff:\t//p" $p/status) $(cut -c1-40 $p/comm)"; done' | sort | uniq -c
  docker exec $C sh -c 'for p in /proc/[0-9]*; do grep -q "^Uid:.1000" $p/status 2>/dev/null && sed -n "s/^CapEff:\t//p" $p/status; done' | grep -qv '^0*$' && bad "a process of the game's user has a capability" || ok "the game's own processes have no capability"
}
reads() { # what the game agent, root without rights over others' files, reads
  docker exec -u 1000 $C sh -c 'stat -c "%a %u:%g %n" /data /data/.opscrew-alive /data/.machine-id /data/log /data/log/console /data/log/console/* /data/serverfiles /data/serverfiles/server.properties /data/serverfiles/logs /data/serverfiles/logs/* 2>/dev/null' | head -20
  docker exec $A sh -c 'id; grep CapEff /proc/1/status'
  for f in .opscrew-alive 'log/console/*console.log'; do n=$(docker exec $A sh -c "cat /data/$f 2>/dev/null | head -c 1 | wc -c"); [ "$n" = 1 ] && ok "$1: the game agent reads $f" || bad "$1: the game agent can't read $f"; done
  docker exec $A sh -c 'cat /data/serverfiles/server.properties > /dev/null 2>&1' && echo "note: $1: the game agent can read server.properties" || echo "note: $1: the game agent can't read server.properties"
}
denied() { docker logs $C 2>&1 | grep -iE "denied|not permitted|couldn't" | cut -c1-200 | sort | uniq -c | sort -rn | head -8; }
CAPS_ALL="CHOWN SETUID SETGID DAC_OVERRIDE FOWNER KILL"
adds() { for c in $CAPS_ALL; do [ "$c" = "$1" ] || printf -- '--cap-add %s ' "$c"; done; }
without() { # a first start on an empty volume with each capability left out in turn
  for c in none $CAPS_ALL; do
    docker rm -f nocap > /dev/null 2>&1; docker volume rm nocap > /dev/null 2>&1
    docker run -d --name nocap --cap-drop ALL $(adds $c) --security-opt no-new-privileges --env-file app.env -v nocap:/data $APP:test > /dev/null
    S=$(date +%s); r="doesn't run after 420 s"
    while [ $(($(date +%s)-S)) -lt 420 ]; do
      [ "$(docker inspect nocap --format '{{.State.Status}}')" = running ] || { r="ends with exit $(docker inspect nocap --format '{{.State.ExitCode}}')"; break; }
      docker exec -u 1000 nocap test -s /data/.opscrew-alive 2>/dev/null && { r="runs"; break; }; sleep 3; done
    echo "without $c: the first start $r after $(($(date +%s)-S)) s: $(docker logs nocap 2>&1 | grep -iE 'denied|not permitted|failed' | cut -c1-140 | sort -u | head -2 | tr '\n' '|')"
  done; docker rm -f nocap > /dev/null; docker volume rm nocap > /dev/null
  printf '#!/bin/bash\nexec sleep 600\n' > stuck.sh; chmod 755 stuck.sh
  for c in none KILL; do S=$(date +%s)
    timeout -k 5 60 docker run --rm --name stuck --cap-drop ALL $(adds $c) --security-opt no-new-privileges --env-file app.env -v "$PWD/stuck.sh:/app/entrypoint-user.sh:ro" $APP:test timeout -s INT 10 /bin/bash /app/entrypoint.sh update > /dev/null 2>&1; e=$?
    docker rm -f stuck > /dev/null 2>&1; echo "a stuck update with a 10 s limit, without $c: ends after $(($(date +%s)-S)) s, exit $e"; done
}
test_it() {
  say "$t"; (plan) > "$T/plan.log" 2>&1; [ $? = 0 ] || { tail -40 "$T/plan.log"; bad "no plan"; return; }; grep blockers "$T/plan.log"; ok "planned by the released core"
  cd "$DIR"; for x in $(grep -E '^[A-Z_]*(PASSWORD|TOKEN|KEY)=.' app.env | cut -d= -f2); do echo "::add-mask::$x"; done
  grep -A8 'cap_add' compose.yaml | head -9; grep ^MEMORY app.env .env 2>/dev/null; df -h / | tail -1
  sh companions.sh; build /data / > /dev/null || { bad "no image"; return; }
  say "first deploy"; T0=$(date +%s); docker compose up -d --no-deps app 2>&1 | tail -1; docker compose up -d --no-deps agent 2>&1 | tail -1
  docker inspect $C --format 'added {{.HostConfig.CapAdd}} dropped {{.HostConfig.CapDrop}} {{.HostConfig.SecurityOpt}}'
  if [ $t = game-fivem ]; then
    key() { for i in $(seq 1 100); do [ "$(docker exec $C stat -c '%a %u' /run/opscrew-fivem/license.cfg 2>/dev/null)" = "600 1000" ] && { ok "$1: the key's file is the game user's alone"; return; }; sleep 6; done; bad "$1: no key file"; docker exec $C ls -la /run/opscrew-fivem; docker logs --tail 40 $C 2>&1 | cut -c1-200; }
    key "first start"; sleep 90; docker exec -u 1000 $C sh -c 'grep -c from-vault /data/serverfiles/server.cfg'; docker logs --tail 15 $C 2>&1 | cut -c1-160
    docker exec $C rm -f /run/opscrew-fivem/license.cfg 2>/dev/null; docker restart $C > /dev/null; sleep 10; key restart; denied
    docker logs $C 2>&1 | grep -q "couldn't write the license key" && bad "the key's file wasn't written"; say "$t end"; return; fi
  alive "first start" $T0 || return; answers; who; reads "first start"; docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' $C
  say "stop and start"; S=$(date +%s); docker compose stop app > /dev/null 2>&1; echo "stopped after $(($(date +%s)-S)) s, exit $(docker inspect $C --format '{{.State.ExitCode}}')"; docker logs --tail 6 $C 2>&1 | cut -c1-160
  T0=$(date +%s); docker compose start app > /dev/null 2>&1; alive restart $T0 || return; answers
  say "second release"; T0=$(date +%s); docker compose up -d --no-deps --force-recreate app agent > /dev/null 2>&1; alive "second release" $T0 || return; answers; reads "second release"
  say "the agent's log"; docker logs $A 2>&1 | cut -c1-200 | sort | uniq -c | sort -rn | head -5; say "denied lines"; denied
  if [ -n "$CAPS" ]; then say "each capability left out"; docker compose down > /dev/null 2>&1; without; fi
  say "$t end"
}
test_it 2>&1 | tee "$LOG"; if grep -E '^FAIL|^Traceback|Error response from daemon' "$LOG"; then exit 1; fi; grep -q "$t end$" "$LOG"
