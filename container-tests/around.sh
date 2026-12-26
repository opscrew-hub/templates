#!/bin/bash
# around.sh <template>: on the real game, whose password the game gets through the start step and
# when LinuxGSM is run without the image's environment (rust, pz); and whether the step's lines
# reach the game's console log (mcb, with a failed address lookup). It prints no password.
. "$T/lib.sh"
eval "$(sed -e '/^test_it 2>&1/d' -e '/^\. "\$T/d' "$T/linuxgsm.sh")"
eval "$(sed -n '/^state() {/p;/^now() {/p;/^runs() {/,/return 1; }$/p;/^tailit() {/p;/^again() {/p' "$T/passwords.sh")"
LOG=$T/around.log; Q="grep -aivE passw|credential|telnet"
case $t in game-rust) V=RUST_RCON_PASSWORD CON=rustserver O=+rcon.password S=rconpassword;; game-pz) V=PZ_ADMIN_PASSWORD CON=pzserver O=-adminpassword S=adminpassword;; game-mcb) V=NONE CON=mcbserver;; esac
D=/data/config-lgsm/$CON
whose() { # the game process's own argument
  for i in $(seq 1 24); do got=$(docker exec -u 1000 $C sh -c 'for p in /proc/[0-9]*; do case $(readlink $p/exe) in /data/serverfiles/*) tr "\0" "\n" < $p/cmdline;; esac; done' 2>/dev/null | grep -axF -A1 -- "$O" | sed -n 2p); [ -n "$got" ] && break; sleep 5; done
  case $got in "$(now)") echo "$1: the project's";; not-used-*) echo "$1: a random one (${#got} characters)";; "") bad "$1: none found"; docker exec -u 1000 $C sh -c 'for p in /proc/[0-9]*; do echo "$(readlink $p/exe) $(tr "\0" " " < $p/cmdline | cut -c1-40)"; done' 2>/dev/null | sort -u | head -20;; owners-own-one) echo "$1: the owner's";; *) bad "$1: another one";; esac; }
clean() { docker exec $C sh -c "cd /app; env -i HOME=/data USER=linuxgsm PATH=\$PATH TERM=xterm gosu linuxgsm ./$CON restart" 2>&1 | $Q | tail -2 | cut -c1-160; sleep 5; whose "$1"; }
f() {
  say "$t"; sudo rm -rf /usr/share/dotnet /usr/local/lib/android /opt/ghc /opt/hostedtoolcache/CodeQL /usr/share/swift /usr/local/.ghcup
  (plan) > "$T/plan.log" 2>&1; [ $? = 0 ] || { tail -40 "$T/plan.log"; bad "no plan"; return; }; ok "planned by the released core"
  cd "$DIR"; for x in $(grep -E '^[A-Z_]*(PASSWORD|TOKEN|KEY)=.' app.env | cut -d= -f2); do echo "::add-mask::$x"; done
  sh companions.sh; build /data / > /dev/null || { bad "no image"; return; }; ls
  if [ $t = game-mcb ]; then
    printf 'services:\n  app:\n    extra_hosts: ["ip-api.com:127.0.0.1", "myip.wtf:127.0.0.1"]\n' > blocked.yaml; M=$(ls compose.y*ml docker-compose.y*ml 2>/dev/null | head -1)
    T0=$(date +%s); docker compose -f "$M" -f blocked.yaml up -d --no-deps app > /dev/null 2>&1; runs "no address found" $T0 || return
    docker exec $C sh -c "cat /app/lgsm/tmp/publicip.json; head -3 /data/log/console/$CON-console.log; grep -c '^server-public-ip' /data/serverfiles/server.properties"
    docker exec $C grep -aq "OpsCrew: LinuxGSM couldn't look up" /data/log/console/$CON-console.log && ok "the console log has the line" || bad "the console log misses the line"
    docker logs $C 2>&1 | grep -ac "OpsCrew: LinuxGSM couldn't look up"
    again "with the lookup" --force-recreate || return; docker exec $C sh -c "grep -a OpsCrew: /data/log/console/$CON-console.log | tail -2; grep '^server-public-ip' /data/serverfiles/server.properties | cut -d. -f1; wc -l < /data/.opscrew-public-ip"
    addr() { docker exec $C sed -n 's/^server-public-ip=//p' /data/serverfiles/server.properties | tr -d '\r'; }
    real=$(addr); [ -n "$real" ] && ok "the lookup gave an address" || bad "no address"
    old() { docker exec $C sh -c "sed -i 's/^server-public-ip=.*/server-public-ip=203.0.113.9/' /data/serverfiles/server.properties; echo 203.0.113.9 > /data/.opscrew-public-ip"; }
    is() { sleep 10; a=$(addr); [ "$a" = "$2" ] && ok "$1" || bad "$1: ${a%%.*}.…"; docker exec $C pgrep -c bedrock_server; }
    old; docker exec $C sh -c "cd /app; gosu linuxgsm ./$CON restart" 2>&1 | tail -1 | cut -c1-160; is "docker exec … restart: the step renews an address it wrote" "$real"
    old; docker exec $C sh -c "cd /app; env -i HOME=/data USER=linuxgsm PATH=\$PATH TERM=xterm gosu linuxgsm ./$CON restart" 2>&1 | tail -1 | cut -c1-160; is "without the image's variables the step is skipped and the address stays" 203.0.113.9
    docker exec $C sh -c "sed -i 's/^server-public-ip=.*/server-public-ip=198.51.100.7/' /data/serverfiles/server.properties"; docker exec $C sh -c "cd /app; gosu linuxgsm ./$CON restart" 2>&1 | tail -1 | cut -c1-160; is "docker exec … restart: an address of the owner's stays" 198.51.100.7
    say "$t end"; return; fi
  again "first start" || return; whose "through the step"; docker exec $C sh -c "ls -la $D; tail -n 2 $D/secrets-$CON.cfg"
  clean "a clean restart"
  docker exec $C sh -c "printf '$S=\"\"\n' >> $D/$CON.cfg"; clean "with an empty line of the owner's"
  docker exec $C sh -c "sed -i '/^$S=/d' $D/$CON.cfg; grep '^$S=' $D/_default.cfg >> $D/secrets-common.cfg"; clean "with LinuxGSM's own line copied"
  docker exec $C sh -c "sed -i '/^$S=/d' $D/secrets-common.cfg; printf '$S=\"owners-own-one\"\n' >> $D/common.cfg"; clean "with a password of the owner's"
  T0=$(date +%s); docker compose restart app > /dev/null 2>&1; runs "the owner's" $T0; whose "through the step, the owner's"; docker exec $C sh -c "grep -a 'OpsCrew:' /data/log/console/$CON-console.log" | tail -2
  docker exec $C sh -c "sed -i '/^$S=/d' $D/common.cfg"; T0=$(date +%s); docker compose restart app > /dev/null 2>&1; runs "through the step again" $T0; whose "through the step again"
  docker logs $C 2>&1 | grep -acF -- "$(now)" | sed 's/$/ lines of the container log hold it/'
  say "$t end"
}
f 2>&1 | tee "$LOG"; if grep -E '^FAIL|Error response from daemon' "$LOG"; then exit 1; fi; grep -q "$t end$" "$LOG"
