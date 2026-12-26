#!/bin/bash
# Stalwart: starts without capabilities, its setup needs the password in its log, and its ports listen.
kept=/var/lib/stalwart
command=
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
agent=$(made)
settings=(-e STALWART_HOSTNAME=mail.example.com -e OPSCREW_MAIL_AGENT_TOKEN="$agent")
port=8080
app web -d > /dev/null; want "$(healthy web /healthz/live 60)" healthy "a new folder"
want "$(docker inspect $id-web --format '{{.RestartCount}} {{.State.Status}}')" "0 running" "its container"
temporary=$(docker logs $id-web 2>&1 | sed -n 's/^ *password: //p')
want "${#temporary}" 16 "the setup password's length"
call() { # credentials, method, arguments: the answer
  docker run --rm --network container:$id-web docker.io/curlimages/curl:8.17.0 -s -m 30 -u "$1" -H 'Content-Type: application/json' \
    -d "{\"using\":[\"urn:ietf:params:jmap:core\",\"urn:stalwart:jmap\"],\"methodCalls\":[[\"$2\",$3,\"0\"]]}" http://127.0.0.1:$port/jmap
}
want "$(status web /jmap -d '{}')" 401 "without a login"
want "$(status web /jmap -d '{}' -u admin:admin)" 401 "with a guessed password"
setup='{"accountId":"singleton","update":{"singleton":{"defaultHostname":"mail.example.com","defaultDomain":"example.com","requestTlsCertificate":false,"generateDkimKeys":true}}}'
lasting=$(call "admin:$temporary" x:Bootstrap/set "$setup" | tr ',{}' '\n' | awk -F'"' '$2 == "secret" { print $4 }')
want "$([ -n "$lasting" ] && echo made)" made "the lasting administrator"
docker restart $id-web > /dev/null; want "$(healthy web /healthz/live 60)" healthy "after the setup"
want "$(status web /jmap/session -u "admin:$temporary")" 401 "the setup password is over"
want "$(status web /jmap/session -u "admin@example.com:$lasting")" 200 "the administrator signs in"
for p in 25 465 993 995 4190; do
  docker exec $id-web bash -c "exec 3<> /dev/tcp/127.0.0.1/$p" 2> /dev/null; want $? 0 "port $p listens"
done
want "$(docker exec $id-web cat /proc/1/environ | tr '\0' '\n' | grep -c AGENT_TOKEN)" 0 "the agent's token in Stalwart's environment"
finish
