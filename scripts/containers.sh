# Shared by the templates' containers.sh scripts, which check in real containers what the unit tests
# can't. By hand, with Docker, from anywhere:
#   bash templates/<template>/containers.sh
# Each makes its own image, network, volume and containers, all named after this process, and removes
# them when it ends. Exit code 1 means that a check failed. Nothing runs them by itself: run one when
# its template's image or release command changes.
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
clean() {
  local left
  left=$(docker ps -aq --filter "name=^$id-")
  [ -z "$left" ] || docker rm -f -v $left > /dev/null 2>&1
  docker network rm $id $id-edge > /dev/null 2>&1
  docker volume rm $id > /dev/null 2>&1
  docker rmi $id > /dev/null 2>&1
  rm -rf "$work"
}
trap clean EXIT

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
  docker run --name $id-$name --network $id --cap-drop ALL --security-opt no-new-privileges \
    -v $id:$kept "${settings[@]}" ${options[@]+"${options[@]}"} $id "$@"
}
release() { # name, then more `docker run` options; the output is in $work/<name>.log
  local name=$1; shift
  app $name --rm "$@" -- $command > "$work/$name.log" 2>&1
}
last() { [ ! -f "$work/a.log" ] || grep . "$work/a.log" | tail -1 | cut -c1-300; }
want() { # got, wanted, what
  if [ "$1" = "$2" ]; then echo "ok   $3: $1"; else echo "FAIL $3: got $1, wanted $2; $(last)"; failed=1; fi
}
said() { grep -cF -- "$1" "$work/a.log"; }
files() { app files --rm -i --entrypoint sh -- -c "$1" 2> /dev/null; }
status() { # container, path, then curl options: the HTTP status, asked inside the container's network
  local to=$1 path=$2; shift 2
  docker run --rm --network container:$id-$to docker.io/curlimages/curl:8.17.0 -s -o /dev/null -m 10 -w '%{http_code}' "$@" "http://127.0.0.1:$port$path"
}
healthy() { # container, path, seconds
  local s
  for s in $(seq "$3"); do [ "$(status "$1" "$2")" = 200 ] && { echo healthy; return; }; sleep 1; done
  echo "not healthy"
}

mariadb() {
  docker run -d --name $id-db --network $id --network-alias db -e MARIADB_ROOT_PASSWORD="$root" -e MARIADB_USER=app \
    -e MARIADB_PASSWORD="$db" -e MARIADB_DATABASE=app docker.io/library/mariadb:11.8 > /dev/null || exit 1
  my() { docker exec -i -e MYSQL_PWD="$root" $id-db "$@" 2> /dev/null; }
  sq() { echo "$1" | my mariadb -h 127.0.0.1 -u root -N app; }
  dump() { my mariadb-dump -h 127.0.0.1 -u root --skip-dump-date app; }
  load() { my mariadb -h 127.0.0.1 -u root app; }
  empty() { sq 'drop database app; create database app'; }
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
  empty() { sq 'drop schema public cascade; create schema public'; }
  count() { sq "select count(*) from information_schema.tables where table_schema = 'public' $1"; }
  answers
}
answers() { for _ in $(seq 60); do [ "$(sq 'select 1')" = 1 ] && return; sleep 1; done; echo "The database didn't start"; exit 1; }
unchanged() { # what, the message's part, then `docker run` options: the release refuses and changes no data
  local what=$1 part=$2 before; shift 2
  before=$(dump | sha256sum); release a "$@"
  want "exit $?, $([ "$before" = "$(dump | sha256sum)" ] && echo unchanged || echo CHANGED), $(said "$part")" "exit 1, unchanged, 1" "$what"
}
stopped() { # seconds: runs a release and kills it after that time
  release b & local p=$!; sleep "$1"; docker kill $id-b > /dev/null 2>&1; wait $p; ended=$?
}
no_database() {
  docker stop $id-db > /dev/null; release a; want "exit $?" "exit 1" "no database"
  docker start $id-db > /dev/null; answers
}
finish() { [ $failed = 0 ] && echo "All checks passed."; exit $failed; }
