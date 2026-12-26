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
mark() { count "and table_name = 'opscrew_install'"; }
state() { echo "mark $(mark), administrators $(sq 'select count(*) from auth_user where is_superuser')"; }
good="exit 0, mark 0, administrators 1"

release a; want "exit $?, $(state)" "$good" "a new database"
hash=$(sq "select password from auth_user where username = 'owner'")
release a; want "exit $?, $(state)" "$good" "a second release"
want "$([ "$hash" = "$(sq "select password from auth_user where username = 'owner'")" ] && echo same)" same "its password"
sq 'create table opscrew_install (id integer)'
release a; want "exit $?, $(state), $(said 'starting over')" "$good, 0" "a site beside the mark"
want "$([ "$hash" = "$(sq "select password from auth_user where username = 'owner'")" ] && echo same)" same "its password then"
half() { [ "$(mark)" = 1 ]; }
for s in 3 6 9 12 16; do
  empty; stopped $s; was="ended with $ended, tables $(count ''), $(state)"
  release a; want "exit $?, $(state)" "$good" "stopped after $s s ($was)"
done
hit
# Between two records of its migrations, which are too close for a time: the database itself picks the
# moment. Once the condition on a table is true, it takes no write to one until the release is killed.
# It looks without keeping a lock, which would stop the migrations. At the end it drops the killed
# release's connections, or a write that waits would still go through.
stopped_at() { # a condition, its table, the table to hold (not given: the migrations' records), what to wait for then
  local on=${2:-django_migrations} hold=${3:-django_migrations} then=${4:-true}
  my psql -h 127.0.0.1 -U app -d app -qAt > "$work/held" << SQL &
do \$\$
declare ends timestamptz := clock_timestamp() + interval '60 seconds';
begin
  while not exists (select from pg_tables where tablename = '$on') and clock_timestamp() < ends loop commit; perform pg_sleep(0.002); end loop;
  while not ($1) and clock_timestamp() < ends loop commit; perform pg_sleep(0.002); end loop;
end \$\$;
begin;
lock table $hold in exclusive mode;
do \$\$
begin
  for i in 1..5000 loop exit when $then; perform pg_sleep(0.002); end loop;
end \$\$;
select 'held';
select pg_sleep(5);
select pg_terminate_backend(pid) from pg_stat_activity where datname = 'app' and pid <> pg_backend_pid();
commit;
SQL
  local lock=$! p
  release b & p=$!
  for _ in $(seq 700); do grep -q held "$work/held" && break; sleep 0.1; done
  docker kill $id-b > /dev/null 2>&1; wait $p; ended=$?; wait $lock
  for _ in $(seq 30); do [ "$(sq "select count(*) from pg_stat_activity where datname = 'app' and pid <> pg_backend_pid()")" = 0 ] && break; sleep 1; done
}
starts_over() { # what
  want "ended with $ended, mark $(mark)" "ended with 137, mark 1" "stopped $1, at $(sq "select count(*) from django_migrations where app = 'documents'") records and $(count '') tables"
  release a; want "exit $?, $(state), $(said 'starting over')" "$good, 1" "the release after it"
}
recorded() { echo "exists (select from django_migrations where app = 'documents' and name like '$1%')"; }
empty; stopped_at "$(recorded '')"; starts_over "among the first migration's records"
empty; stopped_at "$(recorded 1074_)"; starts_over "after the first migration"
empty; stopped_at "$(recorded 1075_)"; starts_over "after the second migration"

goes_on() { # what
  want "ended with $ended, mark $(mark)" "ended with 137, mark 1" "stopped $1, users $(sq "select string_agg(username, ' ' order by id) from auth_user")"
  release a; want "exit $?, $(state), $(said 'starting over')" "$good, 0" "the release after it"
}
empty; stopped_at "exists (select from auth_user)" auth_user auth_user; goes_on "between the last migration and the administrator"
empty; stopped_at "exists (select from auth_user)" auth_user opscrew_install "exists (select from auth_user where is_superuser)"; goes_on "between the administrator and the mark's removal"

no_user() { sq "set session_replication_role = replica; delete from auth_user"; }
half_made() { no_user; sq 'create table opscrew_install (id integer)'; } # a finished site, made to look so
half_made
app doc --rm -- sh -c '. /usr/local/bin/opscrew-env.sh && cd /usr/src/paperless/src && python3 manage.py shell -c "
from documents.models import Document as D; D.objects.bulk_create([D(title=\"kept\", checksum=\"1\", mime_type=\"text/plain\")])"' > "$work/a.log" 2>&1
want "$(sq 'select count(*) from auth_user'), $(sq 'select title from documents_document')" "0, kept" "a document and no user"
release a; want "exit $?, $(state), $(said 'starting over'), $(sq 'select title from documents_document')" "$good, 0, kept" "a document and no user beside the mark"

empty; release a; half_made
sq 'create table other_app (id integer); insert into other_app values (1)'; unchanged "another app's table" "not from Paperless-ngx (other_app)"
sq 'drop table other_app; create view other_view as select id from documents_tag'; unchanged "another app's view of a table" "other objects depend on"
sq "drop view other_view; create role other login password '$db'; grant usage on schema public to other"
unchanged "a login that may not read the users" "permission denied" -e DATABASE_URL="postgres://other:$db@db:5432/app"
sq 'begin; lock table auth_user in exclusive mode; select pg_sleep(70)' > /dev/null & lock=$!
sleep 2; unchanged "a table in use for longer than 30 s" "lock timeout"; wait $lock
release a; want "exit $?, $(state), $(said 'starting over')" "$good, 1" "the release after them"

old_site() { # a version: its own image makes a site with an administrator and a correspondent
  empty
  docker run -d --name $id-old --network $id --network-alias old "$(image broker)" > /dev/null # these need it to make a site
  docker run --rm --network $id --entrypoint sh -e PAPERLESS_REDIS=redis://old:6379 -e PAPERLESS_DBENGINE=postgresql -e PAPERLESS_DBHOST=db -e PAPERLESS_DBNAME=app \
    -e PAPERLESS_DBUSER=app -e PAPERLESS_DBPASS="$db" "${settings[@]}" ghcr.io/paperless-ngx/paperless-ngx:$1 -c 'cd /usr/src/paperless/src &&
    python3 manage.py migrate --no-input && python3 manage.py manage_superuser &&
    python3 manage.py shell -c "from documents.models import Correspondent as C; C.objects.bulk_create([C(name=\"kept\")])"' > "$work/a.log" 2>&1
  want "exit $?, $(site)" "exit 0, owner kept" "a site of $1"
  docker rm -f -v $id-old > /dev/null
}
site() { echo "$(sq 'select username from auth_user where is_superuser') $(sq 'select name from documents_correspondent')"; }
for v in 3.6.2 3.0.5 2.20.15; do
  old_site $v; dump > "$work/site.sql"; half_made
  release a; want "exit $?, $(state), $(said 'starting over')" "$good, 1" "a stopped install with the tables of $v"
  empty; load < "$work/site.sql"; hash=$(sq "select password from auth_user where username = 'owner'")
  release a; want "exit $?, $(state), $(site), $(said 'starting over')" "$good, owner kept, 0" "its update from $v"
  want "$([ "$hash" = "$(sq "select password from auth_user where username = 'owner'")" ] && echo same)" same "its password"
done
# Its last migration is the first one's last record, so it looks like a stopped install, but has a user.
old_site 2.20.4; refused="Cannot upgrade to Paperless-ngx v3 from this version"
unchanged "an update from a version that Paperless-ngx refuses" "$refused"
sq 'create table opscrew_install (id integer)'; unchanged "the same beside the mark" "$refused"
empty; release a > /dev/null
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
