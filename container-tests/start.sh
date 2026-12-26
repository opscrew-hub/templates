#!/bin/bash
# start.sh <template>: what happens when a LinuxGSM game's `start` fails, on the Compose file the
# released core plans. GitHub's and Bitbucket's hosts are away for this game's network at the second
# release and come back later. T is this folder, CATALOG the catalog under test.
. "$T/lib.sh"
eval "$(sed -e '/^test_it 2>&1/d' -e '/^\. "\$T/d' "$T/linuxgsm.sh")"
LOG=$T/start.log
hosts="raw.githubusercontent.com github.com bitbucket.org"
away() { NET=$(docker inspect $C --format '{{range .NetworkSettings.Networks}}{{.NetworkID}} {{end}}' | tr ' ' '\n' | grep . | while read -r n; do docker network inspect "$n" --format '{{(index .IPAM.Config 0).Subnet}}'; done); echo "networks: $NET"
  for n in $NET; do for h in $hosts; do sudo iptables -I DOCKER-USER -s "$n" -p tcp --dport 443 -m string --algo bm --string "$h" -j REJECT --reject-with tcp-reset; done; done
  sudo iptables -L DOCKER-USER -n | head -12; }
back() { for n in $NET; do for h in $hosts; do sudo iptables -D DOCKER-USER -s "$n" -p tcp --dport 443 -m string --algo bm --string "$h" -j REJECT --reject-with tcp-reset; done; done; }
state() { docker inspect $C --format '{{.State.Status}} {{.RestartCount}}'; }
events() { docker events --since "$1" --until "$(date +%s)" --filter container=$C --filter event=start --filter event=die --format '{{.Time}} {{.Action}} {{index .Actor.Attributes "exitCode"}}'; }
files() { docker exec -u 1000 $C sh -c 'cd /data/serverfiles && stat -c "%i %Y %s %n" *.jar server.properties; ls /app/lgsm/modules | wc -l' 2>&1; }
wait_running() { for i in $(seq 1 60); do [ "$(docker inspect $C --format '{{.State.Running}}')" = true ] && return; sleep 1; done; }
start_it() {
  say "$t"; (plan) > "$T/plan.log" 2>&1; [ $? = 0 ] || { tail -40 "$T/plan.log"; bad "no plan"; return; }; ok "planned by the released core"
  cd "$DIR"; for x in $(grep -E '^[A-Z_]*(PASSWORD|TOKEN|KEY)=.' app.env | cut -d= -f2); do echo "::add-mask::$x"; done
  grep -nE 'restart:|stop_grace|init:' compose.yaml
  sh companions.sh; build /data / > /dev/null || { bad "no image"; return; }
  say "first deploy"; T0=$(date +%s); docker compose up -d --no-deps app 2>&1 | tail -1; alive "first start" $T0 || return; answers; before=$(files); echo "$before"
  away
  say "second release, the hosts are away"; T0=$(date +%s); docker compose up -d --no-deps --force-recreate app > /dev/null 2>&1
  while [ "$(docker inspect $C --format '{{.RestartCount}}')" -lt 1 ] && [ $(($(date +%s)-T0)) -lt 900 ]; do sleep 2; done
  wait_running; sleep 3
  say "files cut off by a broken download"; docker exec -u 1000 $C sh -c 'mkdir -p /app/lgsm/tmp /app/lgsm/config-default/config-lgsm/$GAMESERVER; printf "#!/bin/ba" > /app/lgsm/tmp/linuxgsm.sh; printf "## cu" > /app/lgsm/config-default/config-lgsm/$GAMESERVER/_default.cfg; ls -la /app/lgsm/tmp'
  while [ "$(docker inspect $C --format '{{.RestartCount}}')" -lt 3 ] && [ $(($(date +%s)-T0)) -lt 1500 ]; do sleep 2; done
  events $T0 | tee ev.txt
  python3 -I - ev.txt <<'Y'
import sys
e = [l.split() for l in open(sys.argv[1])]
starts = [int(x[0]) for x in e if x[1] == "start"]; codes = [x[2] for x in e if x[1] == "die"]
gaps = [b - a for a, b in zip(starts, starts[1:])]
print("starts", gaps, "seconds apart, exits", codes)
print("ok   Compose starts it again each time" if len(gaps) >= 3 and set(codes) == {"129"} else "FAIL not started again with 129")
print("ok   at least a minute between the tries" if gaps and min(gaps) >= 60 else "FAIL tries too close")
Y
  docker logs $C 2>&1 | grep -aE "OpsCrew|FAIL|ERROR" | cut -c1-200 | uniq -c | tail -12
  say "a stop while the start is failing"; wait_running; sleep 20; state; S=$(date +%s); docker compose stop app > /dev/null 2>&1; echo "stopped after $(($(date +%s)-S)) s, exit $(docker inspect $C --format '{{.State.ExitCode}}')"
  [ $(($(date +%s)-S)) -lt 60 ] && ok "a stop ends it in time" || bad "a slow stop"; sleep 70; [ "$(docker inspect $C --format '{{.State.Status}}')" = exited ] && ok "it stays stopped" || bad "it started again after a stop"
  docker logs --tail 5 $C 2>&1 | cut -c1-160
  say "the hosts are back"; docker compose start app > /dev/null 2>&1; wait_running; sleep 5; back; B=$(date +%s)
  for i in $(seq 1 200); do m=$(docker exec -u 1000 $C stat -c %Y /data/.opscrew-alive 2>/dev/null || echo 0); [ "$m" -ge "$B" ] && break; sleep 3; done
  [ "$m" -ge "$B" ] && ok "the game runs $(($(date +%s)-B)) s after the hosts came back" || { bad "the game doesn't run"; docker logs --tail 60 $C 2>&1 | cut -c1-200; return; }
  answers; docker exec $C sh -c 'wc -c /app/lgsm/tmp/linuxgsm.sh /app/lgsm/config-default/config-lgsm/*/_default.cfg'
  after=$(files); echo "$after"; [ "$(echo "$after" | grep jar)" = "$(echo "$before" | grep jar)" ] && ok "nothing installed is installed again" || bad "the game's files changed"
  say "a game that ran and was stopped"; n=$(state); docker exec -u 1000 -w /app $C sh -c './$GAMESERVER stop' 2>&1 | tail -2 | cut -c1-160; sleep 240; [ "$(state)" = "$n" ] && ok "left alone for 4 minutes: $n" || bad "was $n, now $(state)"
  say "a stop with the game running"; docker compose restart app > /dev/null 2>&1; alive restart "$(date +%s)" ; S=$(date +%s); docker compose stop app > /dev/null 2>&1; echo "stopped after $(($(date +%s)-S)) s, exit $(docker inspect $C --format '{{.State.ExitCode}}')"; docker logs --tail 8 $C 2>&1 | cut -c1-160
  say "$t end"
}
start_it 2>&1 | tee "$LOG"; if grep -E '^FAIL|^Traceback|Error response from daemon' "$LOG"; then exit 1; fi; grep -q "$t end$" "$LOG"
