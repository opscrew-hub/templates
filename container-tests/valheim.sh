#!/bin/bash
# valheim.sh <template>: LinuxGSM's own Valheim settings, then with a password, then without
# crossplay: does the game stay up, and does its query port answer?
. "$T/lib.sh"
eval "$(sed -e '/^test_it 2>&1/d' -e '/^\. "\$T/d' "$T/linuxgsm.sh")"
LOG=$T/valheim.log; CFG=/data/config-lgsm/vhserver/vhserver.cfg
state() { docker inspect $C --format '{{.State.Status}} exit {{.State.ExitCode}} restarts {{.RestartCount}}'; }
look() { # <what>: 5 minutes after a start
  sleep "$2"; say "$1: $(state)"
  docker exec $C sh -c 'date +%s; stat -c "%Y last seen running" /data/.opscrew-alive; ps -eo user,etimes,args | grep -i "valheim_server\|tmux" | grep -v grep | cut -c1-220' | sed 's/-password [^ ]*/-password …/g'
  docker exec $C sh -c 'cat /data/log/console/vhserver-console.log' 2>/dev/null | grep -aiE "password|error|quit|public|crossplay|playfab|Game server connected|listen|bad " | cut -c1-200 | tail -15
  docker logs $C 2>&1 | grep -a "OpsCrew:" | tail -3; docker exec $C sh -c 'cat /proc/net/udp' | awk '{print $2}' | tr '\n' ' '; echo; }
set_cfg() { docker exec -i -u 1000 $C sh -c "cat >> $CFG"; docker compose restart app > /dev/null 2>&1; }
v() {
  say "$t"; (plan) > "$T/plan.log" 2>&1; [ $? = 0 ] || { tail -40 "$T/plan.log"; bad "no plan"; return; }
  cd "$DIR"; for x in $(grep -E '^[A-Z_]*(PASSWORD|TOKEN|KEY)=.' app.env | cut -d= -f2); do echo "::add-mask::$x"; done
  sh companions.sh; build /data / > /dev/null || { bad "no image"; return; }
  docker compose up -d --no-deps app 2>&1 | tail -1
  for i in $(seq 1 200); do docker exec $C test -f $CFG 2>/dev/null && docker logs $C 2>&1 | grep -q "Tail log files" && break; sleep 5; done
  look "LinuxGSM's own settings" 200
  for i in $(seq 1 60); do [ "$(docker inspect $C --format '{{.State.Running}}')" = true ] && break; sleep 1; done; sleep 10
  printf 'serverpassword="Wq7-%s"\n' "$RANDOM$RANDOM" | set_cfg; look "with a password" 240
  (query steam 2457)
  printf '%s\n' "startparameters=\"-name '\${servername}' -password \${serverpassword} -port \${port} -world \${worldname} -public \${public} -savedir '\${savedir}'\"" | set_cfg; look "with a password, without crossplay" 240
  (query steam 2457); say "$t end"
}
v 2>&1 | tee "$LOG"; grep -q "$t end$" "$LOG"
