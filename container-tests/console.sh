#!/bin/bash
# console.sh <template>: a first start with only what the template asks for, and why the game ends.
. "$T/lib.sh"
eval "$(sed -e '/^test_it 2>&1/d' -e '/^\. "\$T/d' "$T/linuxgsm.sh")"
LOG=$T/console.log; Q="grep -aivE pass|credential|telnet|rcon"
f() {
  say "$t"; sudo rm -rf /usr/share/dotnet /usr/local/lib/android /opt/ghc /opt/hostedtoolcache/CodeQL /usr/share/swift /usr/local/.ghcup
  (plan) > "$T/plan.log" 2>&1 || { tail -40 "$T/plan.log"; bad "no plan"; return; }
  cd "$DIR"; for x in $(grep -E '^[A-Z_]*(PASSWORD|TOKEN|KEY)=.' app.env | cut -d= -f2); do echo "::add-mask::$x"; done
  sh companions.sh; build /data / > /dev/null || { bad "no image"; return; }
  docker compose up -d --no-deps app 2>&1 | tail -1
  for i in $(seq 1 400); do docker logs $C 2>&1 | grep -q "Tail log files" && break; sleep 5; done; sleep 25
  say "the game's console, from its start"; docker exec $C sh -c 'cat /data/log/console/*server-console.log' > con.txt 2>/dev/null; wc -l con.txt; $Q con.txt | sed -n '/Initialize engine version/,/Memory Statistics/p' | grep -avE 'Peak|Block|Subsections|ALLOC_|not supported on this GPU|Loaded assembly' | cut -c1-260 | head -400
  say "its end"; $Q con.txt | grep -avE 'Peak|Block|Subsections|ALLOC_' | tail -40 | cut -c1-220
  docker exec $C sh -c 'ls -la /data/log/server /data/serverfiles | head -60; ls -la /data/.local/share 2>&1 | head; ls -la /data/log/game 2>&1 | head'; docker exec $C sh -c 'ps -eo user,args | cut -c1-200'
  say "$t end"; }
f 2>&1 | tee "$LOG"; grep -q "$t end$" "$LOG"
