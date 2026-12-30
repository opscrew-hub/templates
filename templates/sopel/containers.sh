#!/bin/bash
# Sopel in real containers, as OpsCrew starts it: no terminal, no stdin, no capability. A small IRC
# server of its own beside it, so nothing reaches a public network.
kept=/home/sopel/.sopel
settings=(-e SOPEL_CORE_NICK=testbot -e SOPEL_CORE_HOST=irc -e SOPEL_CORE_PORT=6667 -e SOPEL_CORE_USE_SSL=false
  -e "SOPEL_CORE_CHANNELS=#one,#two" -e SOPEL_CORE_OWNER=owner -e SOPEL_LOGIN=nickserv)
. "$(dirname "$0")/../../scripts/containers.sh"
login=$(made)
cat > "$work/irc.py" <<'PY'
import base64, socket, threading
def client(conn):
    nick = "*"
    def send(line): conn.sendall((line + "\r\n").encode())
    for raw in conn.makefile(encoding="utf-8", errors="replace"):
        line = raw.rstrip("\r\n")
        print(line, flush=True)
        word, _, rest = line.partition(" ")
        if word == "CAP" and rest.startswith("LS"): send(":irc CAP * LS :sasl")
        elif word == "CAP" and rest.startswith("REQ"): send(f":irc CAP * ACK {rest[4:]}")
        elif word == "CAP" and rest.startswith("END"):
            send(f":irc 001 {nick} :Welcome"); send(f":irc 376 {nick} :End")
        elif word == "NICK":
            if rest.lstrip(":") == "taken": send(":irc 433 * taken :Nickname is already in use")
            else: nick = rest.lstrip(":")
        elif line == "AUTHENTICATE PLAIN": send("AUTHENTICATE +")
        elif word == "AUTHENTICATE":
            print("SASL", *base64.b64decode(rest).decode().split("\0")[1:], flush=True)
            send(f":irc 903 {nick} :SASL authentication successful")
        elif word == "PING": send(f":irc PONG irc {rest}")
        elif word == "QUIT": # as real servers do; Sopel waits for it
            send("ERROR :Closing Link"); conn.shutdown(socket.SHUT_RDWR); return
        elif word == "JOIN":
            for channel in rest.split(" ")[0].split(","):
                send(f":{nick}!bot@test JOIN {channel}")
                send(f":irc 353 {nick} = {channel} :{nick} owner"); send(f":irc 366 {nick} {channel} :End")
            if "#two" in rest: send(":owner!me@test PRIVMSG #two :.version")
server = socket.create_server(("", 6667))
while True: threading.Thread(target=client, args=(server.accept()[0],), daemon=True).start()
PY
docker create --name $id-irc --network $id --network-alias irc --entrypoint python3 "$(image app)" -u /irc.py > /dev/null || exit 1
docker cp -q "$work/irc.py" $id-irc:/irc.py && docker start $id-irc > /dev/null || exit 1

heard() { # a pattern, then seconds: whether the server heard it since the last `forget`
  local s
  for s in $(seq "$2"); do docker logs --since "$since" $id-irc 2>&1 | grep -q -- "$1" && { echo yes; return; }; sleep 1; done
  echo no
}
forget() { sleep 1; since=$(date -u +%Y-%m-%dT%H:%M:%SZ); }
start() { forget; app bot -d "$@" > /dev/null; }
state() { docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' $id-bot; }
gone() { docker rm -f $id-bot > /dev/null; }

start
want "$(heard '^NICK .*testbot' 60)" yes "a first start connects, with no wizard"
want "$(heard '^JOIN.*#one' 30), $(heard '^JOIN.*#two' 30)" "yes, yes" "it joins both channels"
want "$(heard '^PRIVMSG #two :.*Sopel v\?8.0.4' 30)" yes "it answers a command"
want "$(heard 'IDENTIFY\|None' 3)" no "no login without a password"
want "$(docker exec $id-bot id -u), $(docker exec $id-bot stat -c %a $kept/default.cfg)" "100000, 600" "its own user, a private config"
want "$(docker exec $id-bot sh -c 'touch /home/sopel/.local/bin/x 2> /dev/null && echo writable || echo read-only')" read-only "the bot's code"
echo "     memory: $(docker stats --no-stream --format '{{.MemUsage}}' $id-bot)"
before=$(date +%s); docker stop -t 20 $id-bot > /dev/null; took=$(($(date +%s) - before))
want "$(state), $([ $took -lt 15 ] && echo "in time" || echo "$took s"), $(heard '^QUIT' 3)" "exited 0, in time, yes" "a stop says goodbye"
gone

files "printf '[core]\nprefix = !\n' > $kept/default.cfg; echo 1 > $kept/sopel.pid"
start
want "$(heard '^JOIN.*#two' 60)" yes "a start beside a killed bot's pid file"
want "$(files "cat $kept/default.cfg" | tr '\n' ' ')" "[core] prefix = ! " "the owner's config is kept"
want "$(files "ls $kept" | grep -cx default.db)" 1 "the database is kept"
docker kill $id-bot > /dev/null; forget; docker start $id-bot > /dev/null
want "$(heard '^JOIN.*#two' 60)" yes "the same container again after a kill"
gone

start -e SOPEL_CORE_AUTH_PASSWORD="$login"
want "$(heard "IDENTIFY $login" 60)" yes "the password goes to NickServ"
want "$(docker logs $id-bot 2>&1 | grep -c "$login"), $(files "grep -rlF $login $kept | wc -l")" "0, 0" "and into no log or file"
gone

start -e SOPEL_CORE_NICK=taken -e SOPEL_LOGIN=sasl -e SOPEL_CORE_AUTH_PASSWORD="$login"
want "$(heard '^NICK :\?taken_' 60), $(heard "^SASL taken $login$" 30), $(heard '^JOIN.*#two' 30)" "yes, yes, yes" "SASL uses the bot's own name while its nickname is in use"
gone

app lost --rm -e SOPEL_CORE_HOST=nowhere.invalid > /dev/null 2>&1; want "exit $?" "exit 0" "no server: it ends, with the exit code of a normal end"
finish
