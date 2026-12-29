#!/bin/bash
# Gitea's release command: fresh database, idempotent second release, missing password and recovery.
kept=/var/lib/gitea
command=/usr/local/bin/opscrew-release.sh
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
first=$(made) key=$(made)
settings=(-e DATABASE_URL="postgres://app:$db@db:5432/app" -e GITEA__server__ROOT_URL=https://git.example.com/ -e GITEA_SECRET_KEY="$key"
  -e GITEA_ADMIN_USERNAME=owner -e GITEA_ADMIN_EMAIL=owner@example.com -e GITEA_ADMIN_PASSWORD="$first")
postgres
port=3000
state() { echo "users $(sq 'select count(*) from "user"')"; }
good="exit 0, users 1"
new() { empty; no_files; }
signs_in() { # the administrator's password works
  app web -d > /dev/null; [ "$(healthy web /api/healthz 60)" = healthy ] && status web /api/v1/user -u "owner:$first"
  docker rm -f -v $id-web > /dev/null
}

release a; want "exit $?, $(state)" "$good" "a new database"
want "$(signs_in)" 200 "the administrator signs in"
release a; want "exit $?, $(state)" "$good" "a second release"
new; release a -e GITEA_ADMIN_PASSWORD=; want "exit $?, $(said 'GITEA_ADMIN_PASSWORD are required')" "exit 1, 1" "no password"
no_database
release a; want "exit $?, $(state)" "$good" "then a good release"
finish
