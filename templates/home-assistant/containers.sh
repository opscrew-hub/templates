#!/bin/bash
# Home Assistant's stop for a snapshot, and its database after it.
kept=/config
command=/usr/local/bin/opscrew-release.sh
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
first=$(made)
settings=(-e HA_ADMIN_NAME=Owner -e HA_ADMIN_USERNAME=owner -e HA_LANGUAGE=en -e HA_ADMIN_PASSWORD="$first" -e TZ=UTC)
port=8123
database() { # what SQLite says of the closed database, and the files a cut-off write leaves beside it
  files "python3 -c \"import sqlite3; print(sqlite3.connect('file:$kept/home-assistant_v2.db?immutable=1', uri=True).execute('pragma integrity_check').fetchone()[0])\"; ls $kept | grep -c -e '-wal$' -e '-journal$'" | tr '\n' ' '
}

release a; want "exit $?" "exit 0" "a new folder"
app web -d > /dev/null; want "$(healthy web /manifest.json 120)" healthy "the app"
want "$(status web /api/onboarding/users -X POST -H 'Content-Type: application/json' \
  -d "$(printf '{"name":"Other","username":"other","%s":"%s","client_id":"http://127.0.0.1/","language":"en"}' password "$first")")" 403 "its setup is closed"
sleep 20; stops web
want "$(database)" "ok 0 " "its database, copied now"
docker start $id-web > /dev/null; want "$(healthy web /manifest.json 120)" healthy "it starts again"
want "$(docker logs $id-web 2>&1 | grep -ci 'not properly shut\|corrupt\|malformed')" 0 "database repairs"
finish
