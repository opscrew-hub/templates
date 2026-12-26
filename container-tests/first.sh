#!/bin/bash
# first.sh <template>: a first start with nothing set but what the template asks for: does the game
# run, and does it stay up for 5 minutes?
. "$T/lib.sh"
eval "$(sed -e '/^test_it 2>&1/d' -e '/^\. "\$T/d' "$T/linuxgsm.sh")"
LOG=$T/first.log; Q="grep -aivE pass|credential|telnet|rcon"
state() { docker inspect $C --format '{{.State.Status}} exit {{.State.ExitCode}} restarts {{.RestartCount}}'; }
f() {
  say "$t"; df -h / /mnt 2>/dev/null; sudo rm -rf /usr/share/dotnet /usr/local/lib/android /opt/ghc /opt/hostedtoolcache/CodeQL /usr/share/swift /usr/local/.ghcup; df -h / | tail -1; docker version --format '{{.Server.Version}}'; free -g | sed -n 2p
  (plan) > "$T/plan.log" 2>&1; [ $? = 0 ] || { tail -40 "$T/plan.log"; bad "no plan"; return; }; ok "planned by the released core"
  cd "$DIR"; for x in $(grep -E '^[A-Z_]*(PASSWORD|TOKEN|KEY)=.' app.env | cut -d= -f2); do echo "::add-mask::$x"; done
  sh companions.sh; build /data / > /dev/null || { bad "no image"; return; }
  T0=$(date +%s); docker compose up -d --no-deps app 2>&1 | tail -1; up=; last=
  while [ $(($(date +%s)-T0)) -lt 3600 ]; do
    now=$(state); [ "$now" = "$last" ] || { echo "$(($(date +%s)-T0)) s: $now"; last=$now; }
    case $now in *"restarts 0" | *"restarts "[1-3]) ;; *) break;; esac
    m=$(docker exec -u 1000 $C stat -c %Y /data/.opscrew-alive 2>/dev/null || echo 0)
    [ "$m" -ge "$T0" ] && { up=1; ok "the game was seen running after $(($(date +%s)-T0)) s"; break; }; sleep 5; done
  [ -n "$up" ] || bad "the game never ran: $(state)"
  if [ -n "$up" ]; then sleep 300; m=$(docker exec -u 1000 $C stat -c %Y /data/.opscrew-alive 2>/dev/null || echo 0); a=$(($(date +%s)-m)); [ $a -le 90 ] && ok "it still runs 5 minutes later" || bad "it stopped: last seen running $a s ago, $(state)"; fi
  docker stats --no-stream --format '{{.MemUsage}}' $C; df -h / | tail -1; docker exec $C du -sh /data/serverfiles
  docker exec $C sh -c 'cat /proc/net/udp /proc/net/udp6' | awk '$2 ~ /:/ {split($2, a, ":"); print strtonum("0x" a[length(a)])}' 2>/dev/null | sort -nu | tr '\n' ' '; echo "UDP ports open"
  say "LinuxGSM's log"; docker exec $C sh -c 'grep -aE "START|FAIL|ERROR|WARN" /data/log/script/*server-script.log' 2>/dev/null | $Q | cut -c1-200 | tail -25
  say "the game's console"; docker exec $C sh -c 'cat /data/log/console/*server-console.log' 2>/dev/null | $Q | cut -c1-200 | tail -40
  docker logs $C 2>&1 | grep -a "OpsCrew:" | cut -c1-220 | uniq -c | tail -5; docker logs --tail 40 $C 2>&1 | $Q | cut -c1-160 | tail -15
  say "$t end"
}
f 2>&1 | tee "$LOG"; if grep -E '^FAIL|Error response from daemon' "$LOG"; then exit 1; fi; grep -q "$t end$" "$LOG"
