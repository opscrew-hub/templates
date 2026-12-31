#!/bin/bash
# Forgejo's release command: stopped at several moments, beside another site and with failures.
kept=/var/lib/gitea
command=/usr/local/bin/opscrew-release.sh
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
first=$(made) key=$(made)
settings=(-e DATABASE_URL="postgres://app:$db@db:5432/app" -e FORGEJO__server__ROOT_URL=https://git.example.com/ -e FORGEJO_SECRET_KEY="$key"
  -e FORGEJO_ADMIN_USERNAME=owner -e FORGEJO_ADMIN_EMAIL=owner@example.com -e FORGEJO_ADMIN_PASSWORD="$first")
postgres
port=3000
conf=$kept/custom/conf
state() { echo "mark $(files "ls $conf" | grep -c opscrew-first-admin), users $(sq 'select count(*) from "user"'), tokens $(sq 'select count(*) from access_token')"; }
good="exit 0, mark 0, users 1, tokens 0"
new() { empty; no_files; }
half() { files "test -e $conf/opscrew-first-admin"; }
signs_in() { # the administrator's password works
  app web -d > /dev/null; [ "$(healthy web /api/healthz 60)" = healthy ] && status web /api/v1/user -u "owner:$first"
  docker rm -f -v $id-web > /dev/null
}

release a; want "exit $?, $(state)" "$good" "a new database"
want "$(signs_in)" 200 "the administrator signs in"
app web -d > /dev/null; want "$(healthy web /api/healthz 60)" healthy "the app"; stops web; docker rm -f -v $id-web > /dev/null
# In a Portainer the folder is copied while Forgejo runs, so its issue index may be half-written: Forgejo
# then ends at its start, until that folder is gone (docs/snapshots.md).
index=$kept/indexers
files "head -c 65536 /dev/urandom > $index/issues.bleve/store/root.bolt"
app web -d > /dev/null
want "$(healthy web /api/healthz 20 2> /dev/null), $(docker logs $id-web 2>&1 | grep -c 'nable to initialize .*Bleve Issue Indexer')" "not healthy, 1" "a damaged issue index"
docker rm -f -v $id-web > /dev/null; files "rm -r $index"
app web -d > /dev/null; want "$(healthy web /api/healthz 60)" healthy "without the folder of the index"
docker rm -f -v $id-web > /dev/null
release a; want "exit $?, $(state)" "$good" "a second release"
for s in 1 2 3 4 5 6 8; do
  new; stopped $s; was="ended with $ended, $(state)"
  release a; want "exit $?, $(state)" "$good" "stopped after $s s ($was)"
done
hit
want "$(signs_in)" 200 "the administrator signs in after a stopped install"
files ": > $conf/opscrew-first-admin"; sq 'update "user" set last_login_unix = 1700000000'
account() { sq 'select passwd, salt, lower_name from "user"' | sha256sum; }
kept_account() { # what
  local before; before=$(account); release a
  want "exit $?, $([ "$before" = "$(account)" ] && echo same || echo CHANGED), $(said 'holds a site beside a stopped install')" "exit 1, same, 1" "$1"
}
kept_account "the mark beside an administrator who signed in"
sq "update \"user\" set name = 'someone', lower_name = 'someone'"; kept_account "the mark beside another administrator"
new; release a -e FORGEJO_ADMIN_PASSWORD=; want "exit $?, $(said 'FORGEJO_ADMIN_PASSWORD are required')" "exit 1, 1" "no password"
no_database
release a; want "exit $?, $(state)" "$good" "then a good release"
finish
