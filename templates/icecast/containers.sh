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
want "$(status web /radio.mp3 -X PUT -H 'Content-Type: audio/mpeg' -u source:wrong -d x)" 401 "a source with another password"
want "$(status web /radio.mp3 -X PUT -H 'Content-Type: audio/mpeg' -u "source:$source" -d x)" 200 "a source with its password"
docker restart $id-web > /dev/null; want "$(healthy web /status-json.xsl 60)" healthy "after a restart"
app b --rm -e ICECAST_SOURCE_PASSWORD= > /dev/null 2>&1; want "exit $?" "exit 1" "no source password"
finish
