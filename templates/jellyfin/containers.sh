#!/bin/bash
# Jellyfin's release command: stopped at several moments, twice at once and over unreadable files.
kept=/srv/jellyfin/data
command=/usr/local/bin/opscrew-release.sh
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
first=$(made)
settings=(-e JELLYFIN_ADMIN_USER=owner -e JELLYFIN_ADMIN_PASSWORD="$first")
port=8096
state() { echo "mark $(files "ls $kept" | grep -cx opscrew-install), setup $(files "grep -c '<IsStartupWizardCompleted>true' $kept/config/config/system.xml")"; }
good="exit 0, mark 0, setup 1"
half() { files "test -e $kept/opscrew-install"; }
as_root() { docker run --rm --user 0 --entrypoint sh -v $id:$kept $id -c "$1"; }

release a; want "exit $?, $(state)" "$good" "a new folder"
release a; want "exit $?, $(state)" "$good" "a second release"
# An empty list of proxies is filled by the next release. The visitors' addresses below prove that
# Jellyfin takes the list.
network=$kept/config/config/network.xml
want "$(files "sed -zi 's#<KnownProxies>.*</KnownProxies>#<KnownProxies />#' $network && grep -c '<KnownProxies />' $network")" 1 "its list of proxies, emptied"
release a; want "exit $?, $(files "grep -c '<string>172.16.0.0/12</string>' $network")" "exit 0, 1" "the next release fills it"
app web -d > /dev/null; want "$(healthy web /health 60)" healthy "the app"
# /health answers while Jellyfin still starts; until it's done, nothing else does.
for _ in $(seq 60); do case $(status web /Startup/FirstUser) in 000 | 503) sleep 1 ;; *) break ;; esac; done
want "$(status web /Startup/FirstUser)" 401 "its setup is closed"
proxies media.example.com /health
seen() { # visitor's number, then curl options: the address Jellyfin sees, and whether it's at home
  local from=$1 answer session who; shift
  who="Authorization: MediaBrowser Client=\"test\", Device=\"test\", DeviceId=\"$from$RANDOM\", Version=\"1\""
  answer=$(page $from /Users/AuthenticateByName -H "$who" -H 'Content-Type: application/json' -d "{\"Username\":\"owner\",\"Pw\":\"$first\"}" "$@")
  session=$(tr ',{}' '\n' <<< "$answer" | awk -F'"' '$2 == "AccessToken" { print $4 }')
  echo "$(tr ',{}' '\n' <<< "$answer" | awk -F'"' '$2 == "RemoteEndPoint" { print $4 }')" \
    "$(page $from /System/Endpoint -H "$who, Token=\"$session\"" "$@" | tr ',{}' '\n' | grep '"IsInNetwork"')"
}
for at in $host $direct; do
  want "$(seen 10)" '203.0.113.10 "IsInNetwork":false' "$at: a visitor"
  want "$(seen 20)" '203.0.113.20 "IsInNetwork":false' "$at: another one"
  want "$(seen 10 -H 'X-Forwarded-For: 192.168.1.5')" '203.0.113.10 "IsInNetwork":false' "$at: one that names a home address"
done
# In a Portainer the folder is copied while Jellyfin runs, so its database may not open after a restore.
# Jellyfin's own backup, copied with it, then brings the accounts back as docs/snapshots.md says.
client='Authorization: MediaBrowser Client="test", Device="test", DeviceId="own", Version="1"'
ask() { docker exec -i $id-web curl -s -m 120 -H "$client${session:+, Token=\"$session\"}" -H 'Content-Type: application/json' "$@"; }
sign_in() { # name: sets the session, empty when Jellyfin refuses
  session=
  session=$(ask -d "{\"Username\":\"$1\",\"Pw\":\"$first\"}" http://127.0.0.1:$port/Users/AuthenticateByName | tr ',{}' '\n' | awk -F'"' '$2 == "AccessToken" { print $4 }')
}
sign_in owner
ask -o /dev/null -d "{\"Name\":\"guest\",\"Password\":\"$first\"}" http://127.0.0.1:$port/Users/New
want "$(ask -o /dev/null -w '%{http_code}' -d '{"Database":true}' http://127.0.0.1:$port/Backup/Create)" 200 "Jellyfin's own backup"
stops web
library=$kept/config/data
archive=$(files "ls $library/backups/*.zip")
files "head -c 65536 /dev/urandom > $library/jellyfin.db; rm -f $library/jellyfin.db-*"
docker start $id-web > /dev/null; sleep 30; sign_in guest; want "${session:-refused}" refused "a damaged database"
docker rm -f -v $id-web > /dev/null
files "mv $kept/config $kept/config.broken"
unused=$(made)
app back -d -e JELLYFIN_ADMIN_PASSWORD="$unused" -- sh -c \
  "$command && exec /jellyfin/jellyfin --restore-archive ${archive/config/config.broken}" > /dev/null
for _ in $(seq 120); do docker logs $id-back 2>&1 | grep -q 'Startup complete' && break; sleep 1; done
want "$(docker logs $id-back 2>&1 | grep -c 'Startup complete')" 1 "started once with the backup"
stops back; docker rm -f -v $id-back > /dev/null
release a; want "exit $?" "exit 0" "a release after it"
app web -d > /dev/null
for _ in $(seq 90); do sign_in guest 2> /dev/null; [ -n "$session" ] && break; sleep 1; done
want "$([ -n "$session" ] && echo yes), $(state)" "yes, mark 0, setup 1" "the accounts are back, the setup is closed"
docker rm -f -v $id-web > /dev/null
for s in 1 2 3 5 7 9; do
  no_files; stopped $s; was="ended with $ended, $(state)"
  release a; want "exit $?, $(state)" "$good" "stopped after $s s ($was)"
done
hit
no_files; release b & p=$!; sleep 2; release a; second=$?; wait $p
want "exits $? and $second, $(said 'still running'), $(state)" "exits 0 and 1, 1, mark 0, setup 1" "a second release at the same time"
as_root "chown -R 0:0 $kept/config && chmod -R go-rwx $kept/config"
release a; want "exit $?, $(said 'must belong to the user jellyfin')" "exit 1, 1" "files of another user"
as_root "chown -R 1000:1000 $kept/config"; no_files
release a -e JELLYFIN_ADMIN_PASSWORD=; want "exit $?, $(said 'JELLYFIN_ADMIN_PASSWORD must be set')" "exit 1, 1" "no password"
finish
