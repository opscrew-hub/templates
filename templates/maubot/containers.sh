#!/bin/bash
# maubot in real containers, as OpsCrew starts it: a first start, a second one, a changed password
# and the owner's own config.
kept=/data
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
port=29316 first=$(made) other=$(made)
settings=(-e MAUBOT_PUBLIC_URL=https://bots.example.com -e MAUBOT_ADMIN_USER=owner -e MAUBOT_ADMIN_PASSWORD="$first")
health=/_matrix/maubot/v1/features
login() { status web /_matrix/maubot/v1/auth/login -H 'content-type: application/json' -d "{\"username\":\"$1\",\"password\":\"$2\"}"; }
token() { # user, password: a session's token
  docker run --rm --network container:$id-web docker.io/curlimages/curl:8.17.0 -s -m 10 -H 'content-type: application/json' \
    -d "{\"username\":\"$1\",\"password\":\"$2\"}" "http://127.0.0.1:$port/_matrix/maubot/v1/auth/login" | sed -n 's/.*"token": *"\([^"]*\)".*/\1/p'
}
session() { status web /_matrix/maubot/v1/plugins -H "authorization: Bearer $1"; }
start() { app web -d "$@" > /dev/null; }
gone() { docker rm -f $id-web > /dev/null; }

start
want "$(healthy web $health 60)" healthy "a first start"
want "$(login owner "$first"), $(login owner wrong), $(login root ''), $(login admin admin)" "200, 401, 401, 401" "only the owner signs in"
want "$(status web /_matrix/maubot/v1/plugins), $(status web /_matrix/maubot/)" "401, 200" "the API asks for a login, the page opens"
want "$(docker exec $id-web id -u), $(docker exec $id-web stat -c %a /data/config.yaml)" "1337, 600" "its own user, a private config"
want "$(docker exec $id-web sh -c "tr '\\0' '\\n' < /proc/1/environ" | grep -c MAUBOT_ADMIN_PASSWORD)" 0 "maubot doesn't get the password"
want "$(docker logs $id-web 2>&1 | grep -cF "$first"), $(files "grep -rlF $first /data | wc -l")" "0, 0" "nor any log or file"
old=$(token owner "$first"); want "$(session "$old")" 200 "a session"
echo "     memory: $(docker stats --no-stream --format '{{.MemUsage}}' $id-web)"
before=$(date +%s); docker stop -t 20 $id-web > /dev/null; took=$(($(date +%s) - before))
want "$(docker inspect -f '{{.State.ExitCode}}' $id-web), $([ $took -lt 15 ] && echo "in time" || echo "$took s")" "0, in time" "a stop"
gone

key=$(files "grep unshared_secret /data/config.yaml")
files "sed -i 's/plugin_upload: true/plugin_upload: false/' /data/config.yaml"
start
want "$(healthy web $health 60), $(login owner "$first")" "healthy, 200" "a second start"
want "$([ "$key" = "$(files "grep unshared_secret /data/config.yaml")" ] && echo same), $(files "grep -c 'plugin_upload: false' /data/config.yaml")" "same, 1" "the signing key and the owner's change are kept"
want "$(session "$old")" 200 "a restart keeps the session"
gone

start -e MAUBOT_ADMIN_PASSWORD="$other"
want "$(healthy web $health 60), $(login owner "$other"), $(login owner "$first"), $(session "$old")" "healthy, 200, 401, 401" "a new password ends the old one and its session"
gone

start -e MAUBOT_ADMIN_USER=second -e MAUBOT_ADMIN_PASSWORD="$other"
want "$(healthy web $health 60), $(login second "$other"), $(login owner "$first")" "healthy, 200, 401" "another name and password replace the first"
gone
for bad in MAUBOT_ADMIN_USER=root MAUBOT_ADMIN_PASSWORD= MAUBOT_PUBLIC_URL=; do
  app a --rm -e "$bad" > "$work/a.log" 2>&1; want "exit $?" "exit 1" "refuses $bad"
done
finish
