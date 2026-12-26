#!/bin/bash
# Paperless-ngx's release command, which must not need its broker: stopped, repeated and with failures.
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
for s in 3 6 9 12 16; do
  empty; stopped $s; was="ended with $ended, tables $(count '')"
  release a; want "exit $?, $(state)" "$good" "stopped after $s s ($was)"
done
sq 'update auth_user set is_superuser = false'; release a
want "exit $?, $(said 'has no administrator')" "exit 1, 1" "a user who isn't an administrator has the name"
empty; release a -e PAPERLESS_ADMIN_PASSWORD=; want "exit $?, tables $(count '')" "exit 1, tables 0" "no password"
no_database
release a; want "exit $?, $(state)" "$good" "then a good release"
finish
