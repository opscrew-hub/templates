# Shared by the templates' containers.sh scripts, which check in real containers what the unit tests
# can't. By hand, on Linux with Docker, from anywhere:
#   bash templates/<template>/containers.sh
# Each makes its own image, network, volume and containers, all named after this process, and removes
# them when it ends. Exit code 1 means that a check failed. Nothing runs them by itself: run one when
# its template's image or release command changes.
#
# A script with more kept folders than one mounts each from a volume named `$id-<name>`, which is
# removed too.
#
# A script sets `kept` (the kept folder's path) and `settings` (`docker run` options, the
# environment), sources this file, and ends with `finish`. Containers start as OpsCrew starts them: with no
# capability and no way to new privileges.
set -u
export MSYS_NO_PATHCONV=1
here=$(cd "$(dirname "$0")" && pwd)
id=tpl-$(basename "$here")-$$
work=$(mktemp -d)
failed=0
clean() { # Docker complains about what was never made, so what counts is what is still there afterwards
  local left
  left=$(docker ps -aq --filter "name=^$id-")
  [ -z "$left" ] || docker rm -f -v $left > /dev/null 2>&1
  docker network rm $id $id-edge > /dev/null 2>&1
  docker volume rm $id $(docker volume ls -q --filter "name=^$id-") > /dev/null 2>&1
  docker rmi $id > /dev/null 2>&1
  rm -rf "$work"
  left=$(
    docker ps -a --filter "name=^$id-" --format 'container {{.Names}}'
    docker network ls --format 'network {{.Name}}' | grep -x -e "network $id" -e "network $id-edge"
    docker volume ls --format 'volume {{.Name}}' | grep -x -e "volume $id" -e "volume $id-.*"
    docker image ls --format 'image {{.Repository}}' | grep -x "image $id"
    [ ! -e "$work" ] || echo "folder $work"
  )
  [ -z "$left" ] || { printf 'Could not remove:\n%s\n' "$left"; exit 1; }
}
trap clean EXIT
trap 'exit 130' INT # Ctrl-C ends the script also when the release doesn't take it

cp -r "$here"/files/. "$work"
# {{image:<name>}} becomes template.yaml's pinned image of that name.
awk '/^images:/ { on = 1; next } /^[^ #]/ { on = 0 } !on { next }
  /^  [a-z]/ { sub(":", "", $1); name = $1 } /^    repository:/ { repo[name] = $2 } /^    digest:/ { print name, repo[name] "@" $2 }' \
  "$here/template.yaml" > "$work/images"
image() { awk -v name="$1" '$1 == name { print $2 }' "$work/images"; }
while read -r name ref; do sed -i "s|{{image:$name}}|$ref|g" "$work/Dockerfile"; done < "$work/images"
docker build -q -t $id "$work" || exit 1
docker network create $id > /dev/null && docker volume create $id > /dev/null || exit 1

# A new password, and one for each database login.
made() { head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
root=$(made) db=$(made)

app() { # name, `docker run` options, `--`, then a command (none: the image's own)
  local name=$1 options=(); shift
  while [ $# -gt 0 ] && [ "$1" != -- ]; do options+=("$1"); shift; done
  [ $# -eq 0 ] || shift
  # Ends with 124 after five minutes: no release here takes that long. In the foreground, so that
  # Ctrl-C reaches it.
  timeout --foreground -k 10 300 docker run --name $id-$name --network $id --cap-drop ALL --security-opt no-new-privileges \
    -v $id:$kept "${settings[@]}" ${options[@]+"${options[@]}"} $id "$@"
}
release() { # name, then more `docker run` options; the output is in $work/<name>.log
  local name=$1; shift
  app $name --rm "$@" -- $command > "$work/$name.log" 2>&1
}
last() { [ ! -f "$work/a.log" ] || { echo "the release's last lines:"; grep . "$work/a.log" | tail -10 | cut -c1-300 | sed 's/^/     /'; }; }
want() { # got, wanted, what
  if [ "$1" = "$2" ]; then echo "ok   $3: $1"; else echo "FAIL $3: got $1, wanted $2; $(last)"; failed=1; fi
}
said() { grep -cF -- "$1" "$work/a.log"; }
files() { app files --rm -i --entrypoint sh -- -c "$1" 2> /dev/null; }
no_files() { files "find $kept -mindepth 1 -delete"; nothing "$(files "ls -A $kept | wc -l")" "files"; } # empties the kept folder
nothing() { [ "$1" = 0 ] || { echo "FAIL emptying the data: ${1:-an unknown number of} $2 left"; exit 1; }; }
status() { # container, path, then curl options: the HTTP status, asked inside the container's network
  local to=$1 path=$2; shift 2
  docker run --rm --network container:$id-$to docker.io/curlimages/curl:8.17.0 -s -o /dev/null -m 10 -w '%{http_code}' "$@" "http://127.0.0.1:$port$path"
}
healthy() { # container, path, seconds
  local s
  for s in $(seq "$3"); do [ "$(status "$1" "$2")" = 200 ] && { echo healthy; return; }; sleep 1; done
  echo "not healthy"
}
stops() { # container: stops as OpsCrew stops it for a snapshot of a `stopped` folder, not killed
  local began=$SECONDS code; docker stop -t 120 $id-$1 > /dev/null
  code=$(docker inspect $id-$1 --format '{{.State.ExitCode}}')
  want "$([ "$code" = 137 ] && echo killed || echo "by itself")" "by itself" "it stops, code $code after $((SECONDS - began)) s"
}

mariadb() {
  docker run -d --name $id-db --network $id --network-alias db -e MARIADB_ROOT_PASSWORD="$root" -e MARIADB_USER=app \
    -e MARIADB_PASSWORD="$db" -e MARIADB_DATABASE=app docker.io/library/mariadb:11.8 > /dev/null || exit 1
  my() { docker exec -i -e MYSQL_PWD="$root" $id-db "$@" 2> /dev/null; }
  sq() { echo "$1" | my mariadb -h 127.0.0.1 -u root -N app; }
  dump() { my mariadb-dump -h 127.0.0.1 -u root --skip-dump-date app; }
  load() { my mariadb -h 127.0.0.1 -u root app; }
  empty() { sq 'drop database app; create database app'; nothing "$(count '')" tables; }
  count() { sq "select count(*) from information_schema.tables where table_schema = 'app' $1"; }
  answers
}
postgres() {
  docker run -d --name $id-db --network $id --network-alias db -e POSTGRES_USER=app -e POSTGRES_PASSWORD="$db" \
    -e POSTGRES_DB=app docker.io/library/postgres:18-alpine > /dev/null || exit 1
  my() { docker exec -i -e PGPASSWORD="$db" $id-db "$@" 2> /dev/null; }
  sq() { my psql -h 127.0.0.1 -U app -d app -qAtc "$1"; }
  dump() { my pg_dump -h 127.0.0.1 -U app app | grep -v '^\\\(un\)\?restrict'; }
  load() { my psql -h 127.0.0.1 -U app -d app -q > /dev/null; }
  empty() { sq 'drop schema public cascade; create schema public'; nothing "$(count '')" tables; }
  count() { sq "select count(*) from information_schema.tables where table_schema = 'public' $1"; }
  answers
}
answers() { for _ in $(seq 60); do [ "$(sq 'select 1')" = 1 ] && return; sleep 1; done; echo "The database didn't start"; exit 1; }
unchanged() { # what, the message's part, then `docker run` options: the release refuses and changes no data
  local what=$1 part=$2 before; shift 2
  before=$(dump | sha256sum); release a "$@"
  want "exit $?, $([ "$before" = "$(dump | sha256sum)" ] && echo unchanged || echo CHANGED), $(said "$part")" "exit 1, unchanged, 1" "$what"
}
# Runs a release and kills it after that many seconds. A kill can come before the install did anything
# or after its end, so `halves` counts those that hit it in between: the script's `half` tells.
halves=0
stopped() {
  release b & local p=$!; sleep "$1"; docker kill $id-b > /dev/null 2>&1; wait $p; ended=$?
  if [ $ended = 137 ] && half; then halves=$((halves + 1)); fi
}
hit() { want "$([ $halves -gt 0 ] && echo yes)" yes "stops that left a half-made install, $halves"; }
# OpsCrew's proxies in front of the container `web`, as OpsCrew 0.2.17 runs them: Caddy with HTTPS,
# then kamal-proxy. Under the name in `direct` there is Caddy only, as on a Portainer. `visit` asks
# from an address of its own, so 203.0.113.<n> stands for a visitor on the internet.
direct=portainer.example.com
proxies() { # host name, health path
  host=$1
  docker network create --subnet 203.0.113.0/24 $id-edge > /dev/null || exit 1
  local site to
  for site in "$host kamal-proxy:80" "$direct $id-web:$port"; do
    to=${site#* }
    printf '%s {\n\ttls internal\n\tencode zstd gzip\n\treverse_proxy %s {\n\t\tflush_interval -1\n\t}\n\theader {\n\t\t-Server\n\t}\n}\n' "${site%% *}" "$to"
  done > "$work/Caddyfile"
  docker run -d --name $id-kamal --network $id --network-alias kamal-proxy docker.io/basecamp/kamal-proxy:v0.10.4 > /dev/null || exit 1
  docker create --name $id-caddy --network $id-edge --ip 203.0.113.2 docker.io/library/caddy:2.11.7-alpine > /dev/null || exit 1
  docker network connect $id $id-caddy
  docker cp -q "$work/Caddyfile" $id-caddy:/etc/caddy/Caddyfile && docker start $id-caddy > /dev/null
  sleep 3
  docker exec $id-kamal kamal-proxy deploy app --target $id-web:$port --host $host --health-check-path "$2" \
    --deploy-timeout 60s --drain-timeout 30s --target-timeout 300s || failed=1
  for _ in $(seq 20); do [ "$(visit 250 "$2")" = 200 ] && return; sleep 1; done
  echo "FAIL the proxies: $(visit 250 "$2")"; failed=1
}
page() { # visitor's number, path, then curl options: the answer; `at` is the host name, if another
  local from=203.0.113.$1 path=$2 name=${at:-$host}; shift 2
  docker run --rm --network $id-edge --ip $from docker.io/curlimages/curl:8.17.0 -s -k -m 20 \
    --resolve $name:443:203.0.113.2 "$@" "https://$name$path"
}
visit() { local n=$1 path=$2; shift 2; page $n "$path" -o /dev/null -w '%{http_code}' "$@"; } # the status

no_database() {
  docker stop $id-db > /dev/null; release a; want "exit $?" "exit 1" "no database"
  docker start $id-db > /dev/null; answers
}
finish() { [ $failed = 0 ] && echo "All checks passed."; exit $failed; }
