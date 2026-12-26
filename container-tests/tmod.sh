#!/bin/bash
# tmod.sh <template>: plans tModLoader with the released core for a server and deploys its own Compose
# file: first start, a player's handshake with and without the password, a restart, a second release
# and OpsCrew's snapshot and restore, each on the same world.
set -o pipefail
. "$T/lib.sh"
t=$1 APP=tml; P=$T/run/$APP; DIR=$OPSCREW_APPS_DIR/$APP; C=$APP-app-1; LOG=$T/$t.log
export COMPOSE_PROJECT_NAME=$APP OPSCREW_HOME=$T/home
ok() { echo "ok   $*"; }; bad() { echo "FAIL $*"; }
eval "$(sed -n '/^plan() {/,/^}/p' "$T/minecraft.sh")"
join() { # <password>: Terraria's protocol, as tModLoader's own client begins it
  PW="$1" python3 -I - <<'Y'
import os, socket, struct, time
def text(s): b = s.encode(); return bytes([len(b)]) + b
def ask(version, pw):
    s = socket.create_connection(("127.0.0.1", 7777), 10); s.settimeout(15); f = s.makefile("rb")
    def send(kind, body=b""): s.sendall(struct.pack("<HB", len(body) + 3, kind) + body)
    def read(): n, kind = struct.unpack("<HB", f.read(3)); return kind, f.read(n - 3)
    send(1, text(version)); seen = []
    for _ in range(40):
        kind, body = read(); seen.append(kind)
        if kind == 2: return seen, bytes(c if 32 <= c < 127 else 32 for c in body).decode().strip()[:200]
        if kind == 37: send(38, text(pw)); continue
        if kind in (3, 251): return seen, "let in"
    return seen, "?"
end = time.time() + 300
while True:
    try: first = ask("Terraria279", ""); break
    except (OSError, struct.error) as e:
        if time.time() > end: print("no answer:", e); raise SystemExit(1)
        time.sleep(3)
print("a game without tModLoader:", *first)
for v in ("tModLoader v2026.10.3.1!2026.10.3",):
    for name, pw in (("the password", os.environ["PW"]), ("another", "not-" + os.environ["PW"]), ("none", "")):
        try: print(f"{v} with {name}:", *ask(v, pw))
        except (OSError, struct.error) as e: print(f"{v} with {name}: closed", e)
Y
}
world() { # the world's own id, which a new world doesn't share
  docker run --rm -v ${APP}_files:/d:ro python:3-alpine python -I -c '
import struct
d = open("/d/Worlds/world.wld", "rb").read(); n, = struct.unpack_from("<h", d, 24); o, = struct.unpack_from("<i", d, 26)
o += 1 + d[o]; o += 1 + d[o] + 8; print(d[o:o + 16].hex(), len(d))' 2>&1 | tail -1; }
ready() { S=$(date +%s); while [ $(($(date +%s)-S)) -lt 900 ]; do s=$(docker inspect $C --format '{{.State.Status}} {{.RestartCount}}'); [ "$s" = "running 0" ] || break; docker logs --since "$2" $C 2>&1 | grep -aq "Server started" && { ok "$1: started after $(($(date +%s)-S)) s"; return 0; }; sleep 2; done; bad "$1: $s"; docker logs --tail 40 $C 2>&1 | cut -c1-200; return 1; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
check() { W=$(world); [ "${W%% *}" = "${W0%% *}" ] && ok "$1: the same world ($W)" || bad "$1: another world: $W, not $W0"; [ "$(docker ps -q --filter volume=${APP}_files --filter name=app | wc -l)" = 1 ] && ok "$1: one server on it" || bad "$1: more than one server on it"; }
nowhere() { # the password: not in the container's log, not in a file under /data (tModLoader's own logs too), not in the process list
  n=$(docker logs $C 2>&1 | grep -cF -- "$PWD1"); [ "$n" = 0 ] && ok "$1: the container's log doesn't hold the password" || bad "$1: $n lines of the container's log hold the password"
  m=$(docker exec -u 1000 -e N="$PWD1" $C sh -c 'grep -rlaF -- "$N" /data; [ $? -le 1 ] || echo unreadable' 2>&1 | tr '\n' ' '); [ -z "$m" ] && ok "$1: no file in /data holds it, of $(docker exec -u 1000 $C sh -c 'find /data -type f | wc -l') files, $(docker exec -u 1000 $C sh -c 'find /data/tModLoader-Logs -type f | wc -l') of them tModLoader's logs" || bad "$1: these files hold it: $m"
  l=$(docker exec -e N="$PWD1" $C sh -c 'n=0; g=0; for p in /proc/[0-9]*; do c=$(tr "\0" " " < $p/cmdline 2>/dev/null); case $c in *tModLoader.dll*) g=1;; esac; case $c in *"$N"*) n=$((n+1));; esac; done; echo "$g $n"')
  [ "$l" = "1 0" ] && ok "$1: the process list has the game and not the password" || bad "$1: the process list (game seen, processes with the password): $l"
  docker exec -u 1000 -e N="$PWD1" $C sh -c 'stat -c "the game reads: %a %u %n" /tmp/opscrew-serverconfig.txt; grep -cxF -- "password=$N" /tmp/opscrew-serverconfig.txt' | tr '\n' ' '; echo
}
own() { # <what> <sed's change of the owner's file> <the password that counts> <one that doesn't>: how the game itself reads the file
  docker exec -u 1000 $C sh -c 'cp /data/serverconfig.txt /tmp/c && sed "$1" /tmp/c > /data/serverconfig.txt && rm /tmp/c' sh "$2"; s=$(now); docker compose restart app > /dev/null 2>&1; ready "$1" "$s" || return
  echo "given: $(docker exec -u 1000 $C sh -c 'tr "\0" " " < /proc/$(pgrep -o dotnet || echo 1)/cmdline' | grep -oE 'config [^ ]*')"
  j=$(join "$3"); grep -q "with the password: .*let in" <<< "$j" && ok "$1: the password that counts is let in" || { bad "$1: not let in"; echo "$j"; }
  j=$(join "$4"); grep -q "with the password: .*let in" <<< "$j" && bad "$1: the other one is let in" || ok "$1: the other one is refused"; }
test_it() {
  say "$t"; (plan) > "$T/plan.log" 2>&1; [ $? = 0 ] || { tail -40 "$T/plan.log"; bad "no plan"; return; }; grep blockers "$T/plan.log"; ok "planned by the released core"
  cd "$DIR"; for x in $(grep -E '^[A-Z_]*(PASSWORD|TOKEN|KEY)=.' app.env | cut -d= -f2); do echo "::add-mask::$x"; done
  PWD1=$(sed -n 's/^TML_SERVER_PASSWORD=//p' app.env); [ -n "$PWD1" ] && ok "the setting has a value" || bad "no value"
  sh companions.sh; docker network create opscrew-edge > /dev/null 2>&1; build /data / > /dev/null || { bad "no image"; return; }
  say "without a value"; sed 's/^TML_SERVER_PASSWORD=.*/TML_SERVER_PASSWORD=/' app.env > none.env; docker run --rm --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID --env-file none.env $APP:test 2>&1 | tail -2; echo "exit ${PIPESTATUS[0]}"
  say "first deploy"; s=$(now); docker compose up -d --no-deps app 2>&1 | tail -1; docker compose up -d --no-deps agent > /dev/null 2>&1; ready "first start" "$s" || return; join "$PWD1"
  nowhere "first start"
  docker exec $C sh -c 'stat -c "%a %u %n" /data /data/serverconfig.txt /data/Worlds/*; grep -E "^(Uid|CapEff)" /proc/1/status'; docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' $C; W0=$(world); echo "world $W0"
  say "stop and start"; S=$(date +%s); docker compose stop app > /dev/null 2>&1; echo "stopped after $(($(date +%s)-S)) s, exit $(docker inspect $C --format '{{.State.ExitCode}}')"; docker logs --tail 3 $C 2>&1 | cut -c1-120
  s=$(now); docker compose start app > /dev/null 2>&1; ready restart "$s" || return; check restart
  say "second release"; { echo "FROM $APP:base"; echo "LABEL second=release"; tail -n +2 "$P.seal"; } | docker build -q -t $APP:test - > /dev/null; s=$(now); docker compose up -d --no-deps --force-recreate app agent > /dev/null 2>&1; ready "second release" "$s" || return; check "second release"; join "$PWD1"; nowhere "second release"
  say "how the game reads the owner's file"; docker exec $C cp -p /data/serverconfig.txt /data/kept.txt
  own "Password= in another case" 's/^password=.*/Password=OwnersOwn1/' OwnersOwn1 "$PWD1"
  own "old Mac line endings" 's/^Password=.*/password=OwnersOwn2/;s/$/\r/' OwnersOwn2 "$PWD1"; docker exec -u 1000 $C sh -c 'tr -d "\n" < /data/serverconfig.txt > /tmp/c; cat /tmp/c > /data/serverconfig.txt; rm /tmp/c; wc -l < /data/serverconfig.txt'
  own "old Mac line endings, no line feed" 's/a^//' OwnersOwn2 "$PWD1"
  docker exec -u 1000 $C sh -c 'cat /data/kept.txt > /data/serverconfig.txt'
  own "a line that doesn't begin with the key" 's/^motd=.*/ password=OwnersOwn3/' "$PWD1" OwnersOwn3
  docker exec -u 1000 $C sh -c 'cat /data/kept.txt > /data/serverconfig.txt; rm -f /data/kept.txt'; s=$(now); docker compose restart app > /dev/null 2>&1; ready "the first file again" "$s" || return; nowhere "the first file again"
  [ "$(docker exec $C sh -c 'ls /tmp | grep -c opscrew-serverconfig')" = 1 ] && ok "one copy of the settings" || bad "copies of the settings"
  docker exec $APP-agent-1 sh -c 'tr "\0" "\n" < /proc/1/environ' 2>/dev/null | grep -c '^GAMESRV_AGENT_TOKEN=' | sed 's/$/ token in the agent/'; docker exec $APP-agent-1 sh -c 'for p in /proc/[0-9]*; do tr "\0" "\n" < $p/environ 2>/dev/null; done' | grep -c '^TML_SERVER_PASSWORD=' | sed "s/\$/ of the agent's own processes have the password (docker exec's shell is one)/"
  say "OpsCrew's snapshot and its restore"; A=$(docker inspect $C --format "{{.State.StartedAt}}"); sh snapshot.sh take manual 2>&1 | tail -2; [ "$(docker inspect $C --format "{{.State.StartedAt}} {{.State.Status}}")" = "$A running" ] && ok "the game ran on during the snapshot" || bad "the snapshot restarted the game"; id=$(ls .snapshots | grep -v '\.log$\|\.partial$\|\.taking$' | tail -1); docker exec -u 1000 $C sh -c 'echo x > /data/after.txt'
  echo "$id - $(($(date +%s)+600))" > .restore-snapshot; s=$(now); sh snapshot.sh restore "$id" 2>&1 | tail -2; ready "after the restore" "$s"; check "after the restore"; docker exec $C test -e /data/after.txt && bad "the change is still there" || ok "the change is gone"
  docker logs $APP-agent-1 2>&1 | cut -c1-160 | sort | uniq -c | sort -rn | head -3; say "$t end"
}
test_it 2>&1 | tee "$LOG"; if grep -E '^FAIL|^Traceback|Error response from daemon' "$LOG"; then exit 1; fi; grep -q "$t end$" "$LOG"
