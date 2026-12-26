#!/bin/bash
# passwords.sh <template>: the template's password setting on the real game: the game takes the
# project's value and no other, a changed one counts from the next start, the owner's own stays,
# and no log holds it.
. "$T/lib.sh"
eval "$(sed -e '/^test_it 2>&1/d' -e '/^\. "\$T/d' "$T/linuxgsm.sh")"
LOG=$T/passwords.log; Q="grep -aivE passw|credential|telnet"
case $t in game-rust) V=RUST_RCON_PASSWORD;; game-vh) V=VH_SERVER_PASSWORD;; game-ark) V=ARK_ADMIN_PASSWORD;; game-pw) V=PW_ADMIN_PASSWORD;; esac
CON=$(node -p "({'game-rust':'rustserver','game-vh':'vhserver','game-ark':'arkserver','game-pw':'pwserver'})['$t']"); CFG=/data/config-lgsm/$CON/$CON.cfg
ARK=/data/serverfiles/ShooterGame/Saved/Config/LinuxServer/GameUserSettings.ini; PAL=/data/serverfiles/Pal/Saved/Config/LinuxServer/PalWorldSettings.ini
state() { docker inspect $C --format '{{.State.Status}} exit {{.State.ExitCode}} restarts {{.RestartCount}}'; }
now() { sed -n "s/^$V=//p" app.env; }
runs() { # <what> <since>
  S=$(date +%s); while [ $(($(date +%s)-S)) -lt 3000 ]; do m=$(docker exec -u 1000 $C stat -c %Y /data/.opscrew-alive 2>/dev/null || echo 0); [ "$m" -ge "$2" ] && { ok "$1: the game runs after $(($(date +%s)-S)) s, $(state)"; return 0; }; sleep 5; done; bad "$1: it doesn't run: $(state)"; tailit; return 1; }
tailit() { docker exec $C sh -c "tail -40 /data/log/console/$CON-console.log" 2>/dev/null | $Q | cut -c1-180; docker logs --tail 25 $C 2>&1 | $Q | cut -c1-180; }
ip() { docker inspect $C --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' | cut -d' ' -f1; }
try() { # <password>: does the game's remote console take it?
  case $t in game-rust) k="web $(ip) 28016";; game-ark) k="source $(ip) 27020";; game-pw) k="source $(ip) 25575";; esac; PW=$1 TRIES=${2:-1} python3 -I "$T/rcon.py" $k; }
holds() { # <value>: where in the container's log and the game's data
  n=$(docker logs $C 2>&1 | grep -acF -- "$1"); f=$(docker exec -e N="$1" $C sh -c 'grep -rlaF -- "$N" /data /tmp /app 2>/dev/null' | tr '\n' ' ')
  echo "$n lines of the container's log hold it; files: ${f:-none}"; for x in $f; do case $x in */log/* | *.log | *Logs*) docker exec -e N="$1" $C sh -c 'grep -haF -- "$N" "$0" | sed "s/$N/<it>/g" | cut -c1-300 | head -3' "$x";; esac; done
  [ "$n" = 0 ] || docker logs $C 2>&1 | grep -aF -- "$1" | sed "s/$1/<it>/g" | cut -c1-200 | sort | uniq -c | head -5; }
ini() { case $t in game-ark) docker exec $C sh -c "head -c 2 $ARK | od -An -tx1; grep -an 'ServerAdminPassword\|^\[ServerS\|RCONEn' $ARK";; game-pw) docker exec $C sh -c "grep -aoE '(AdminPassword|RCONEnabled|RCONPort)=[^,)]*' $PAL";; esac | sed "s/$(now)/<the project's>/g"; }
again() { T0=$(date +%s); docker compose up -d --no-deps ${2:-} app > /dev/null 2>&1; runs "$1" $T0; }
f() {
  say "$t"; sudo rm -rf /usr/share/dotnet /usr/local/lib/android /opt/ghc /opt/hostedtoolcache/CodeQL /usr/share/swift /usr/local/.ghcup; df -h / | tail -1
  (plan) > "$T/plan.log" 2>&1; [ $? = 0 ] || { tail -40 "$T/plan.log"; bad "no plan"; return; }; ok "planned by the released core"
  cd "$DIR"; for x in $(grep -E '^[A-Z_]*(PASSWORD|TOKEN|KEY)=.' app.env | cut -d= -f2); do echo "::add-mask::$x"; done
  [ -n "$(now)" ] && ok "the setting has a value" || { bad "no value"; return; }
  sh companions.sh; build /data / > /dev/null || { bad "no image"; return; }
  say "without a value"; sed "s/^$V=.*/$V=/" app.env > none.env; docker run --rm --env-file none.env $APP:test 2>&1 | tail -2; echo "exit ${PIPESTATUS[0]}"
  again "first start" || return; ini
  if [ $t = game-vh ]; then
    sleep 200; echo "after 200 s: $(state), processes: $(docker exec $C pgrep -c valheim_server)"; tailit | grep -aiE "error|bad|quit|connected" | head; holds "$(now)"
    say "the game's own check"; world() { docker exec -i -u 1000 $C sh -c "cat >> $CFG"; T0=$(date +%s); docker compose restart app > /dev/null 2>&1; sleep 100; echo "$1: $(docker exec $C sh -c "pgrep -c valheim_server; grep -aiE 'bad pass|password|DungeonDB|Game server connected' /data/log/console/vhserver-console.log | cut -c1-160 | head -4" 2>&1 | tr '\n' '|')"; }
    printf 'preexecutable="env"\nservername="Opencourt"\nserverpassword="ncour"\n' | world "a part of the server's name"
    printf 'servername="Opencourt"\nserverpassword="vhser"\n' | world "a part of the world's name"
    printf 'serverpassword="Zq81x"\n' | world "neither, 5 characters"
    say "with the step again"; printf 'preexecutable="/usr/local/bin/opscrew-game-start-step.sh --launch-game"\n' | world "the owner's own in LinuxGSM's config"; docker logs $C 2>&1 | grep -a "OpsCrew:" | tail -3; docker exec $C sh -c 'tr "\0" " " < /proc/$(pgrep -o valheim_server)/cmdline' | grep -c -- "-password Zq81x"
    say "$t end"; return; fi
  if [ $t != game-rust ]; then # the owner turns the remote console on, to see which password counts
    sleep 60; docker compose stop -t 120 app > /dev/null 2>&1; echo "stopped: $(state)"; docker cp $C:$([ $t = game-ark ] && echo $ARK || echo $PAL) s.ini
    [ $t = game-ark ] && sed -i 's/^\(\[ServerSettings\]\)\r*$/\1\nRCONEnabled=True/' s.ini || sed -i 's/RCONEnabled=False/RCONEnabled=True/' s.ini
    docker cp -a s.ini $C:$([ $t = game-ark ] && echo $ARK || echo $PAL); T0=$(date +%s); docker compose start app > /dev/null 2>&1; docker exec $C chown 1000:1000 $([ $t = game-ark ] && echo $ARK || echo $PAL); runs "with the remote console" $T0 || return; ini; fi
  [ $t = game-rust ] && { for i in $(seq 1 60); do docker exec $C sh -c "grep -aqi 'startup complete' /data/log/console/$CON-console.log /data/log/server/* 2>/dev/null" && break; sleep 10; done; echo "ready after $((i*10)) s"; docker exec $C sh -c 'grep -ahi "rcon" /data/log/console/*console.log /data/log/server/* 2>/dev/null' | sed "s/$(now)/<it>/g" | cut -c1-200 | sort -u | head; docker exec $C sh -c 'tr "\0" "\n" < /proc/$(pgrep -o RustDedicated)/cmdline' | grep -a "^+rcon" ; docker exec $C cat /data/config-lgsm/rustserver/common.cfg; }
  a=$(now); echo "the project's: $(try "$a" 90); another: $(try "not-$a"); none: $(try "")"
  holds "$a"
  say "a new value"; b=$(openssl rand -hex 16); echo "::add-mask::$b"; sed -i "s/^$V=.*/$V=$b/" app.env; again "a new value" --force-recreate || return
  echo "the new one: $(try "$b" 90); the one before: $(try "$a")"; ini
  docker logs $C 2>&1 | grep -a "OpsCrew:" | tail -3
  say "the owner's own"; if [ $t = game-rust ]; then echo 'rconpassword="owners-own-one"' | docker exec -i -u 1000 $C sh -c "cat >> $CFG"; else docker compose stop -t 120 app > /dev/null 2>&1; F=$([ $t = game-ark ] && echo $ARK || echo $PAL); docker cp $C:$F s.ini; sed -i "s/$b/owners-own-one/" s.ini; docker cp -a s.ini $C:$F; fi
  T0=$(date +%s); docker compose restart app > /dev/null 2>&1; runs "the owner's own" $T0 || return; ini; echo "the owner's: $(try owners-own-one 90); the project's: $(try "$b")"; docker exec $C sh -c "grep -ah 'OpsCrew:' /data/log/console/$CON-console.log" | tail -2; docker logs $C 2>&1 | grep -a "OpsCrew:" | tail -3
  say "$t end"
}
f 2>&1 | tee "$LOG"; if grep -E '^FAIL|Error response from daemon' "$LOG"; then exit 1; fi; grep -q "$t end$" "$LOG"
