#!/bin/bash
# Paperless-ngx's release command, which must not need its broker: stopped, repeated and with failures.
# Then the app behind OpsCrew's proxies: its limits, ten failed sign-ins and five API-token requests a
# minute, count each address alone, and a request without the proxies' header still gets in.
kept=/usr/src/paperless/storage
command=/usr/local/bin/opscrew-release.sh
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
first=$(made) key=$(made)
settings=(-e DATABASE_URL="postgres://app:$db@db:5432/app" -e PAPERLESS_SECRET_KEY="$key" -e PAPERLESS_URL=https://paperless.example.com
  -e PAPERLESS_ADMIN_USER=owner -e PAPERLESS_ADMIN_MAIL=owner@example.com -e PAPERLESS_ADMIN_PASSWORD="$first")
postgres
state() { echo "administrators $(sq 'select count(*) from auth_user where is_superuser')"; }
good="exit 0, administrators 1"

release a; want "exit $?, $(state)" "$good" "a new database"
hash=$(sq "select password from auth_user where username = 'owner'")
release a; want "exit $?, $(state)" "$good" "a second release"
want "$([ "$hash" = "$(sq "select password from auth_user where username = 'owner'")" ] && echo same)" same "its password"
# Some of its tables, or all of them and no administrator yet.
half() { [ "$(count '')" -gt 0 ] && [ "$(sq 'select count(*) from auth_user where is_superuser')" != 1 ]; }
for s in 3 6 9 12 16; do
  empty; stopped $s; was="ended with $ended, tables $(count '')"
  release a; want "exit $?, $(state)" "$good" "stopped after $s s ($was)"
done
hit
sq 'update auth_user set is_superuser = false'; release a
want "exit $?, $(said 'has no administrator')" "exit 1, 1" "a user who isn't an administrator has the name"
empty; release a -e PAPERLESS_ADMIN_PASSWORD=; want "exit $?, tables $(count ''), $(said 'PAPERLESS_ADMIN_PASSWORD: is empty')" "exit 2, tables 0, 1" "no password"
no_database
release a; want "exit $?, $(state)" "$good" "then a good release"

docker run -d --name $id-broker --network $id --network-alias broker --user 999:1000 --tmpfs /data:uid=999,gid=1000 \
  "$(image broker)" valkey-server --dir /data > /dev/null
port=8000 login=/accounts/login/ form=$(made)
settings+=(-e PAPERLESS_ALLOWED_HOSTS='*')
app web -d > /dev/null; want "$(healthy web $login 120)" healthy "the app"
proxies paperless.example.com $login
# Paperless-ngx itself, asked with the environment that both services start with (`with-contenv`).
services=/etc/s6-overlay/s6-rc.d
want "$(docker exec $id-web sh -c "head -qn 1 $services/svc-webserver/run $services/svc-worker/run | grep -c with-contenv")" 2 "services that start with it"
want "$(docker exec $id-web /command/with-contenv sh -c 'cd "$PAPERLESS_SRC_DIR" && python3 manage.py shell -c "from django.conf import settings; print(settings.MIDDLEWARE[0])"' 2>&1 | tail -1)" \
  opscrew_visitor.visitor_address "what reads the visitor's address"

# The name and password of a sign-in, sent to `visit` or `status`.
fields() { sent=(-H "Origin: https://paperless.example.com" -b "csrftoken=$form" --data-urlencode "csrfmiddlewaretoken=$form" --data-urlencode "login=$1" --data-urlencode "password=$2"); }
result() { case $1 in 302) echo in ;; 200 | 429) echo refused ;; *) echo "no answer: $1" ;; esac; }
sign_in() { local from=$1; shift; fields owner "$first"; result "$(visit $from $login "${sent[@]}" "$@")"; }
ten() { local i; for i in $(seq 10); do fields "$(made)" "$(made)"; visit $1 $login "${sent[@]}" > /dev/null; done; }
ask() { local from=$1 path=$2; shift 2; visit $from $path --data-urlencode "username=owner" --data-urlencode "password=$1"; }
five() { local i; for i in $(seq 5); do ask $1 /api/token/ "$(made)" > /dev/null; done; }
limits() { # where, two addresses
  want "$(sign_in $2)" in "$1, a sign-in"
  ten $2
  want "$(sign_in $2)" refused "$1, after ten failed ones"
  want "$(sign_in $3)" in "$1, another address"
  want "$(sign_in $2 -H 'X-Forwarded-For: 203.0.113.77')" refused "$1, the first one that names another address"
  five $2
  want "$(ask $2 /api/token/ "$first")" 429 "$1, an API token after five requests"
  want "$(ask $3 /api/token/ "$first")" 200 "$1, another address's API token"
}
limits "a server" 10 20
at=$direct
limits "a Portainer" 30 40
at=
fields owner "$first"
want "$(result "$(status web $login "${sent[@]}")")" in "a sign-in without the header"

echo "A page about otters" > "$work/page.txt"
docker run --rm --network container:$id-web -v "$work/page.txt:/page.txt:ro" docker.io/curlimages/curl:8.17.0 -s -o /dev/null -u "owner:$first" \
  -F document=@/page.txt http://127.0.0.1:$port/api/documents/post_document/
for _ in $(seq 90); do [ "$(sq 'select count(*) from documents_document')" = 1 ] && break; sleep 1; done
want "$(sq 'select count(*) from documents_document')" 1 "the worker reads an uploaded document"
want "$(docker logs $id-web 2>&1 | grep -c 'Traceback')" 0 "errors in the log"
finish
