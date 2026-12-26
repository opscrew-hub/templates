#!/bin/bash
# sdtd.sh: 7 Days to Die as the template starts it, then in Steam-only mode by start options:
# start, an answer to Steam's query, a restart, and Steam's own check of the files.
t=${1:-game-sdtd}; . "$T/lib.sh"
eval "$(sed -e '/^test_it 2>&1/d' -e '/^\. "\$T/d' "$T/linuxgsm.sh")"
eval "$(sed -n '/^state() {/p' "$T/passwords.sh")"
LOG=$T/sdtd.log CON=/data/log/console/sdtdserver-console.log CFG=/data/config-lgsm/sdtdserver/sdtdserver.cfg; Q="grep -aivE passw|credential|telnet"
seen() { docker exec $C sh -c "grep -aE '\[Platform\] Using|\[EOS\]|EAC|NoLoginTicket|DeviceId|StartGame done|GamePref.*(Crossplay|EACEn)|configfile property|Command line arg|quit|Exception' $CON" | $Q | cut -c1-230 | sort -u -k3 | head -${1:-40}; }
begin() { # <what>: 0 when the game says it is up
  docker exec $C sh -c ": > $CON" 2>/dev/null; docker compose restart app > /dev/null 2>&1; S=$(date +%s)
  while [ $(($(date +%s)-S)) -lt 1500 ]; do docker exec $C grep -aq "StartGame done" $CON 2>/dev/null && { ok "$1: StartGame done after $(($(date +%s)-S)) s, $(state)"; seen; query steam 26900; return 0; }; sleep 5; done
  bad "$1: not up: $(state)"; seen; docker exec $C tail -30 $CON | $Q | cut -c1-200; return 1; }
f() {
  say "$t"; sudo rm -rf /usr/share/dotnet /usr/local/lib/android /opt/ghc /opt/hostedtoolcache/CodeQL /usr/share/swift /usr/local/.ghcup
  (plan) > "$T/plan.log" 2>&1; [ $? = 0 ] || { tail -40 "$T/plan.log"; bad "no plan"; return; }; ok "planned"
  cd "$DIR"; for x in $(grep -E '^[A-Z_]*(PASSWORD|TOKEN|KEY)=.' app.env | cut -d= -f2); do echo "::add-mask::$x"; done
  sh companions.sh; build /data / > /dev/null || { bad "no image"; return; }
  docker compose up -d --no-deps app > /dev/null 2>&1
  for i in $(seq 1 240); do docker exec $C grep -aqE "StartGame done|NoLoginTicket" $CON 2>/dev/null && break; sleep 10; done
  say "the first start, as the template starts it: Steam players"; seen; query steam 26900; docker compose logs app 2>&1 | grep "OpsCrew:" | cut -c1-200
  before=$(docker exec $C md5sum /data/serverfiles/platform.cfg /data/serverfiles/sdtdserver.xml); docker exec $C cat /data/serverfiles/platform.cfg; sleep 60; echo "after a minute: $(state)"
  say "a restart"; begin "a restart"
  say "LinuxGSM's own check of the files, which puts the game's platform.cfg back"
  docker exec $C sh -c 'echo "# changed" >> /data/serverfiles/platform.cfg'; docker exec $C sh -c "cd /app; gosu linuxgsm ./sdtdserver validate" 2>&1 | tr '\r' '\n' | grep -aiE "valid|success|error|fail|start" | cut -c1-160 | tail -6
  after=$(docker exec $C md5sum /data/serverfiles/platform.cfg /data/serverfiles/sdtdserver.xml); [ "$before" = "$after" ] && ok "both files are the game's again" || { bad "files changed"; echo "$before"; echo "$after"; }
  begin "after the check"
  say "an update"; docker exec $C sh -c "cd /app; gosu linuxgsm ./sdtdserver force-update" 2>&1 | tr '\r' '\n' | grep -aiE "success|error|fail|start|update" | cut -c1-160 | tail -6; sleep 90; seen; query steam 26900; state
  say "crossplay"; docker exec $C sh -c ": > $CON"; sed -i 's/^SDTD_PLAYERS=.*/SDTD_PLAYERS=crossplay/' app.env; grep SDTD_PLAYERS app.env; docker compose up -d --no-deps app > /dev/null 2>&1; sleep 90; seen; docker compose logs app 2>&1 | grep "OpsCrew:" | tail -2 | cut -c1-200; state
  say "Steam players again"; sed -i 's/^SDTD_PLAYERS=.*/SDTD_PLAYERS=steam/' app.env; docker compose up -d --no-deps app > /dev/null 2>&1; begin "Steam players again"
  say "with an extra option of the owner's"; docker exec -i -u 1000 $C sh -c "cat >> $CFG" <<< "startparameters=\"-quit -batchmode -nographics -configfile=\${servercfgfullpath} -EACEnabled=true -dedicated\""; docker exec $C sh -c ": > $CON"; docker compose restart app > /dev/null 2>&1; sleep 90; seen 6; state
  say "$t end"
}
f 2>&1 | tee "$LOG"; if grep -E '^FAIL|Error response from daemon' "$LOG"; then exit 1; fi; grep -q "$t end$" "$LOG"
