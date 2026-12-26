#!/bin/bash
# Runs the release command in containers: stopped at several moments, twice at once, beside other
# data and with failures. By hand, with Docker, from anywhere:
#   bash templates/pterodactyl/containers.sh
# It makes its own image, network, volume and database, and removes them when it ends. Exit code 1
# means that a check failed. Nothing runs it by itself: run it when the release command changes.
set -u
export MSYS_NO_PATHCONV=1
here=$(cd "$(dirname "$0")" && pwd)
id=tpl-pterodactyl-$$
work=$(mktemp -d)
clean() {
  docker rm -f -v $id-a $id-b $id-db > /dev/null 2>&1
  docker network rm $id > /dev/null 2>&1
  docker volume rm $id > /dev/null 2>&1
  docker rmi $id > /dev/null 2>&1
  rm -rf "$work"
}
trap clean EXIT
# The first repository and digest are the Panel's.
panel=$(awk '/^ *repository:/ && !r { r = $2 } /^ *digest:/ && !d { d = $2 } END { print r "@" d }' "$here/template.yaml")
cp "$here"/files/* "$work"
sed "s|{{image:app}}|$panel|" "$here/files/Dockerfile" > "$work/Dockerfile"
(cd "$work" && docker build -q -t $id .) || exit 1

made() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
root=$(made) db=$(made) first=$(made)
docker network create $id > /dev/null && docker volume create $id > /dev/null || exit 1
docker run -d --name $id-db --network $id --network-alias db -e MYSQL_ROOT_PASSWORD="$root" -e MYSQL_USER=app \
  -e MYSQL_PASSWORD="$db" -e MYSQL_DATABASE=app docker.io/library/mysql:8.4 > /dev/null || exit 1
my() { docker exec -i -e MYSQL_PWD="$root" $id-db "$@" 2> /dev/null; }
sq() { echo "$1" | my mysql -h db -u root -N app; }
ready() { for _ in $(seq 60); do [ "$(sq 'select 1')" = 1 ] && return; sleep 1; done; echo "MySQL didn't start"; exit 1; }
ready

release() { # name, then more `docker run` options
  local name=$1; shift
  docker run --rm --name $id-$name --network $id --cap-drop ALL --security-opt no-new-privileges \
    -v $id:/app/storage/app -e APP_KEY="$first" -e HASHIDS_SALT="$first" -e APP_URL=https://panel.example.com \
    -e DATABASE_URL="mysql://app:$db@db:3306/app" -e PANEL_ADMIN_EMAIL=owner@example.com \
    -e PANEL_ADMIN_USERNAME=admin -e PANEL_ADMIN_PASSWORD="$first" "$@" $id release > "$work/$name.log" 2>&1
}
count() { sq "select count(*) from information_schema.tables where table_schema = 'app' $1"; }
state() { echo "mark $(count "and table_name = 'opscrew_install'"), users $(sq 'select count(*) from users')"; }
last() { echo "the release's last lines:"; grep . "$work/a.log" | tail -10 | cut -c1-300 | sed 's/^/     /'; }
failed=0
want() { # got, wanted, what
  if [ "$1" = "$2" ]; then echo "ok   $3: $1"; else echo "FAIL $3: got $1, wanted $2; $(last)"; failed=1; fi
}
empty() { sq 'drop database app; create database app'; [ "$(count '')" = 0 ] || { echo "FAIL emptying the database"; exit 1; }; }
mark() { sq 'create table opscrew_install (id int)'; }
dump() { my mysqldump -h db -u root --skip-dump-date --no-tablespaces app; }
refuse() { # what, the message's part, then more options
  local what=$1 part=$2 before; shift 2
  before=$(dump | sha256sum); release a "$@"
  want "exit $?, $([ "$before" = "$(dump | sha256sum)" ] && echo unchanged || echo CHANGED), $(grep -cF "$part" "$work/a.log")" "exit 1, unchanged, 1" "$what"
}
good="exit 0, mark 0, users 1"
beside="To keep that Panel, remove the table"
nobody="It has no user"
partly="holds only part of a Panel"

release a; want "exit $?, $(state)" "$good" "a new database"
release a; want "exit $?, $(state)" "$good" "a second release"
want "$(dump | grep -c opscrew_install)" 0 "lines naming the mark in the dump"
dump > "$work/dump.sql"; empty; my mysql -h db -u root app < "$work/dump.sql"
release a; want "exit $?, $(state)" "$good" "after the dump's restore"

# A kill can come before the install did anything or after its end, so those in between are counted.
halves=0
for s in 0.4 0.6 0.8 1 1.2 1.4 1.6 2 3 4 5 6; do
  empty; release b & p=$!; sleep $s; docker kill $id-b > /dev/null 2>&1; wait $p; ended=$?
  [ $ended != 137 ] || [ "$(count "and table_name = 'opscrew_install'")" != 1 ] || halves=$((halves + 1))
  was="ended with $ended, tables $(count ''), $(state)"
  release a; want "exit $?, $(state)" "$good" "stopped after $s s ($was)"
done
want "$([ $halves -gt 0 ] && echo yes)" yes "stops that left a half-made install, $halves"
empty; mark; release a; want "exit $?, $(state)" "$good" "stopped between the mark and the first migration"
kept=$(sq 'select password from users'); mark
release a; want "exit $?, $(state)" "$good" "stopped right before the mark is removed"
want "$([ "$kept" = "$(sq 'select password from users')" ] && echo same)" same "its administrator"
empty; release a -e PANEL_ADMIN_USERNAME=Admin; mark
release a -e PANEL_ADMIN_USERNAME=Admin; want "exit $?, $(state)" "$good" "the same with a capital letter in the name"

for start in "a new database" "a stopped install"; do
  empty; [ "$start" = "a new database" ] || mark
  release a & p=$!; release b; second=$?; wait $p
  want "exits $? and $second, $(state)" "exits 0 and 0, mark 0, users 1" "two releases at once on $start"
done

# Each case below leaves one thing only that says the database is in use.
quiet() { sq 'delete from activity_log_subjects; delete from activity_logs'; }
mark; quiet; sq "update users set username = 'someone'"; refuse "another user" "$beside"
sq "update users set username = 'admin', password = reverse(password)"; refuse "the same name, another password" "$beside"
sq 'drop table opscrew_install'; sq 'delete from users'
refuse "no mark and no user" "$partly"
empty; release a; mark; quiet
sq "create table t as select * from users; update t set id = id + 1, uuid = uuid(), username = 'second', email = 'second@example.com'; insert into users select * from t; drop table t"
want "$(sq 'select count(*) from users')" 2 "a second user is there"; refuse "the administrator and a second user" "$beside"
sq 'delete from users'; sq "insert into locations (short, \`long\`) values ('a', 'b')"; refuse "a location, no user" "$nobody"
sq 'delete from locations'
sq "create table t as select * from eggs limit 1; update t set id = 9999, uuid = uuid(), name = 'mine', author = 'someone@example.com'; insert into eggs select * from t; drop table t"
want "$(sq "select count(*) from eggs where name = 'mine'")" 1 "an egg of one's own is there"; refuse "an egg of one's own, no user" "$nobody"
empty; sq 'create table something (id int)'; refuse "an empty table without the mark" "$partly"

empty; release a -e PANEL_ADMIN_PASSWORD=; want "exit $?, $(state)" "exit 1, mark 1, users 0" "no password"
release a -e PANEL_ADMIN_EMAIL=nonsense; want "exit $?, $(state)" "exit 1, mark 1, users 0" "a wrong address"
docker stop $id-db > /dev/null; release a; want "exit $?" "exit 1" "no database"
docker start $id-db > /dev/null; ready
release a; want "exit $?, $(state)" "$good" "then a good release"
[ $failed = 0 ] && echo "All checks passed."
exit $failed
