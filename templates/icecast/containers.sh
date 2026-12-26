#!/bin/bash
# Icecast: starts without capabilities, keeps its admin pages private, and takes a source with its
# password only.
kept=/var/lib/icecast
command=
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
source=$(made) relay=$(made) admin=$(made)
settings=(-e ICECAST_HOSTNAME=radio.example.com -e ICECAST_ADMIN_EMAIL=owner@example.com -e ICECAST_SOURCE_PASSWORD="$source"
  -e ICECAST_RELAY_PASSWORD="$relay" -e ICECAST_ADMIN_PASSWORD="$admin")
port=8000
app web -d > /dev/null; want "$(healthy web /status-json.xsl 60)" healthy "a new folder"
want "$(status web /admin/)" 404 "the admin pages"
encoder() { # a password: Icecast's first answer to an encoder, which asks before it sends any sound
  printf 'PUT /radio.mp3 HTTP/1.1\r\nHost: radio.example.com\r\nAuthorization: Basic %s\r\nContent-Type: audio/mpeg\r\nExpect: 100-continue\r\nTransfer-Encoding: chunked\r\n\r\n' \
    "$(printf 'source:%s' "$1" | base64 -w 0)" > "$work/encoder"
  docker run --rm -v "$work/encoder:/encoder:ro" --network container:$id-web --entrypoint sh docker.io/curlimages/curl:8.17.0 \
    -c '(cat /encoder; sleep 3) | timeout 5 nc 127.0.0.1 8000' 2> /dev/null | awk 'NR == 1 { print $2 }'
}
want "$(encoder wrong)" 401 "a source with another password"
want "$(encoder "$source")" 100 "a source with its password"
docker restart $id-web > /dev/null; want "$(healthy web /status-json.xsl 60)" healthy "after a restart"
release a -e ICECAST_SOURCE_PASSWORD=; want "exit $?, $(said 'ICECAST_SOURCE_PASSWORD must be set')" "exit 1, 1" "no source password"
finish
