#!/bin/bash
# Uptime Kuma's release command: stopped at several moments, beside other data and with failures.
kept=/app/data
command=/usr/local/bin/opscrew-release.sh
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
first=$(made)
settings=(-e DATABASE_URL="mysql://app:$db@db:3306/app" -e UPTIME_KUMA_ADMIN_USER=owner -e UPTIME_KUMA_ADMIN_PASSWORD="$first")
mariadb
state() { echo "mark $(count "and table_name = 'opscrew_install'"), users $(sq 'select count(*) from user')"; }
good="exit 0, mark 0, users 1"

release a; want "exit $?, $(state)" "$good" "a new database"
release a; want "exit $?, $(state)" "$good" "a second release"
dump > "$work/site.sql"
half() { [ "$(count "and table_name = 'opscrew_install'")" = 1 ]; }
for s in 0.5 0.7 1 1.2 1.5 2 2.5 3 4 5 7; do
  empty; stopped $s; was="ended with $ended, tables $(count ''), $(state)"
  release a; want "exit $?, $(state)" "$good" "stopped after $s s ($was)"
done
hit
site() { empty; load < "$work/site.sql"; }
site; sq "create table opscrew_install (id int); update user set username = 'someone'"
unchanged "another user beside the mark" "holds a site beside a stopped install"
site; sq "create table opscrew_install (id int)"; changed=$(made)
unchanged "the same name with another password" "holds a site beside a stopped install" -e UPTIME_KUMA_ADMIN_PASSWORD="$changed"
site; sq 'delete from user'; unchanged "a site without its user" "only part of a site"
empty; release a -e UPTIME_KUMA_ADMIN_PASSWORD=; want "exit $?, tables $(count ''), $(said 'UPTIME_KUMA_ADMIN_PASSWORD must be set')" "exit 1, tables 0, 1" "no password"
no_database
release a; want "exit $?, $(state)" "$good" "then a good release"
finish
