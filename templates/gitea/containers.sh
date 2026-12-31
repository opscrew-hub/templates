#!/bin/bash
# Gitea's release command: fresh database, idempotent second release, missing password, recovery, and
# a site whose administrator's name belongs to an account that isn't one.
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
app web -d > /dev/null; want "$(healthy web /api/healthz 60)" healthy "the app"; stops web; docker rm -f -v $id-web > /dev/null
# In a Portainer the folder is copied while Gitea runs, so its issue index may be half-written: Gitea
# then ends at its start, until that folder is gone (docs/snapshots.md).
index=$kept/indexers
files "head -c 65536 /dev/urandom > $index/issues.bleve/store/root.bolt"
app web -d > /dev/null
want "$(healthy web /api/healthz 20 2> /dev/null), $(docker logs $id-web 2>&1 | grep -c 'nable to initialize .*Bleve Issue Indexer')" "not healthy, 1" "a damaged issue index"
docker rm -f -v $id-web > /dev/null; files "rm -r $index"
app web -d > /dev/null; want "$(healthy web /api/healthz 60)" healthy "without the folder of the index"
docker rm -f -v $id-web > /dev/null
release a; want "exit $?, $(state)" "$good" "a second release"
new; release a -e GITEA_ADMIN_PASSWORD=; want "exit $?, $(said 'GITEA_ADMIN_PASSWORD are required')" "exit 1, 1" "no password"
no_database
release a; want "exit $?, $(state)" "$good" "then a good release"
taken="exit 0, users 1, admins 0, 1"
sq 'update "user" set is_admin = false'
admins() { echo "admins $(sq 'select count(*) from "user" where is_admin')"; }
release a -e GITEA_ADMIN_EMAIL=new@example.com
want "exit $?, $(state), $(admins), $(said 'No administrator was made')" "$taken" "the name is another account's"
release a -e GITEA_ADMIN_USERNAME=new
want "exit $?, $(state), $(admins), $(said 'No administrator was made')" "$taken" "the email is another account's"
release a -e GITEA_ADMIN_USERNAME=new -e GITEA_ADMIN_EMAIL=new@example.com
want "exit $?, $(state), $(admins)" "exit 0, users 2, admins 1" "a name and email of its own"
finish
