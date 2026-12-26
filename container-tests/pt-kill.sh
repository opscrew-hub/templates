# The release command, stopped at several moments, beside other data and with failures.
. $T/lib.sh
cd $OPSCREW_APPS_DIR/tfd-pterodactyl; export COMPOSE_PROJECT_NAME=tfd-pterodactyl
my() { docker compose exec -T mysql sh -c 'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec "$@"' x "$@" 2>/dev/null; }
sq() { echo "$1" | my mysql -h mysql -u root -N app; }
empty() { my mysql -h mysql -u root -e "DROP DATABASE IF EXISTS app; CREATE DATABASE app" < /dev/null; init > /dev/null; }
rel() { docker compose --profile '*' run --rm --no-deps -T --name tfd-pterodactyl-rel "$@" release < /dev/null > rel.log 2>&1; }
n() { sq "select count(*) from information_schema.tables where table_schema='app'"; }
mark() { sq "select count(*) from information_schema.tables where table_schema='app' and table_name='opscrew_install'"; }
last() { grep -v 'Container\|INFO\|DONE' rel.log | grep . | tail -1 | cut -c1-230; }
state() { echo "mark $(mark), users $(sq 'select count(*) from users')"; }
dump() { my mysqldump -h mysql -u root --skip-dump-date --no-tablespaces app < /dev/null; }
want() { [ "$1" = "$2" ] && echo "ok   $3: $1; $(last)" || echo "FAIL $3: got $1, wanted $2; $(last)"; }
done0="exit 0, mark 0, users 1"
docker compose stop app worker scheduler > /dev/null 2>&1
say "stopped at moments"
for s in 0.4 0.5 0.6 0.7 0.8 0.9 1 1.1 1.2 1.3 1.4 1.5 1.6 1.7 1.8 2 2.5; do
  empty; rel & p=$!; sleep $s; docker kill tfd-pterodactyl-rel > /dev/null 2>&1; wait $p; a=$?; was="exit $a, tables $(n), $(state)"
  rel; want "exit $?, $(state)" "$done0" "stopped at $s s ($was), the next release"
done
say "stopped between the mark and the first migration"
empty; sq "create table opscrew_install (id int)"; rel; want "exit $?, $(state)" "$done0" "only the mark"
say "stopped right before the mark is removed"
sq "create table opscrew_install (id int)"; h=$(sq "select password from users"); rel; want "exit $?, $(state)" "$done0" "the mark beside its administrator"
want "$(sq 'select password from users' | sha256sum)" "$(echo "$h" | sha256sum)" "the same administrator"
say "a finished install's dump"; dump > d.sql; want "$(grep -c opscrew_install d.sql)" 0 "lines in the dump naming the mark"
my mysql -h mysql -u root -e "DROP DATABASE app; CREATE DATABASE app" < /dev/null; my mysql -h mysql -u root app < d.sql; init > /dev/null; rel; want "exit $?, $(state)" "$done0" "restored, then a release"
refuse() { b=$(dump | sha256sum); rel; r=$?; want "exit $r, $([ "$b" = "$(dump | sha256sum)" ] && echo unchanged || echo CHANGED)" "exit 1, unchanged" "$1"; }
say "refused, nothing deleted"
sq "create table opscrew_install (id int)"; sq "update users set username='someone'"; refuse "the mark and another user"
sq "delete from users"; sq "insert into locations (short,\`long\`) values ('a','b')"; refuse "the mark, no user, a location"
sq "drop table opscrew_install"; refuse "no mark, no user"
say "failures end with 1"
empty; rel -e PANEL_ADMIN_PASSWORD=; want "exit $?, $(state)" "exit 1, mark 1, users 0" "no password"
rel -e PANEL_ADMIN_EMAIL=nonsense; want "exit $?, $(state)" "exit 1, mark 1, users 0" "a wrong address"
docker compose stop mysql > /dev/null 2>&1; rel; want "exit $?" "exit 1" "no database"; docker compose up -d --no-deps --wait mysql > /dev/null 2>&1
rel; want "exit $?, $(state)" "$done0" "then a good one"
say "the kill test's end"
