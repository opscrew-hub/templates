#!/bin/bash
# AzuraCast with the capabilities template.yaml gives it back and no other: a station on the air, a
# clean stop, what the radio agent says of it, and a snapshot put back on the same server and on a new
# one. About 10 minutes. With ANSWERS=<folder> it saves what AzuraCast answered the agent there.
kept=/var/lib/mysql
command=
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
port=80
agent=$(made) admin=$(made)
declare -A folder=([mysql]=$kept [stations]=/var/azuracast/stations [uploads]=/var/azuracast/storage/uploads [backups]=/var/azuracast/backups)
for name in stations uploads backups; do settings+=(-v $id-$name:${folder[$name]}); done
mounts=(-v $id:$kept "${settings[@]}")
caps=$(sed -n 's/^  capAdd: \[\(.*\)\]$/\1/p' "$here/template.yaml" | tr -d ,)
[ -n "$caps" ] || { echo "template.yaml has no capAdd"; exit 1; }
for cap in $caps; do settings+=(--cap-add $cap); done
# The memory is the template's least.
settings+=(--memory 2048m -e MYSQL_PASSWORD="$db" -e MYSQL_ROOT_PASSWORD="$root" -e OPSCREW_RADIO_AGENT_TOKEN="$agent")

web() { app web -d --network-alias app > /dev/null; healthy web /api/status 240; }
cli() { docker exec $id-web azuracast_cli "$@"; }
now() { docker exec $id-web curl -s -m 10 http://127.0.0.1/api/nowplaying; }
sound() { # what a listener hears in ten seconds, asked for up to a minute
  local bytes
  for _ in $(seq 6); do
    bytes=$(docker exec $id-web curl -s -m 10 http://127.0.0.1:8000/radio.mp3 | wc -c)
    [ "$bytes" -gt 50000 ] && { echo sound; return; }; sleep 5
  done
  echo "silence ($bytes bytes)"
}
plays() { # a song, seconds
  local s
  for s in $(seq $(($2 / 5))); do now | grep -qF "\"title\":\"$1\"" && { echo "plays $1"; return; }; sleep 5; done
  echo "doesn't play $1"
}
sql() { docker exec -e MYSQL_PWD="$db" $id-web mariadb -u azuracast -N azuracast -e "$1"; }
songs() { sql 'select count(*) from station_media m join station_playlist_media p on p.media_id = m.id'; }
stops() { # as OpsCrew stops the app for a snapshot
  local began=$SECONDS; docker stop -t 120 $id-web > /dev/null
  echo "exit $(docker inspect $id-web --format '{{.State.ExitCode}}'), MariaDB shut down $(docker logs --tail 60 $id-web 2>&1 | grep -c 'mariadbd: Shutdown complete')"
  echo "     stopped after $((SECONDS - began)) s" >&2
}
# The radio agent as OpsCrew runs it, a worker of the app's image, until its first report, which goes
# to a server on its own loopback address instead of the dashboard.
cat > "$work/report.mjs" <<'JS'
import { spawn } from "node:child_process";
import { createServer } from "node:http";
const server = createServer(async (request, response) => {
  let body = "";
  for await (const part of request) body += part;
  response.end("{}");
  console.log(body);
  agent.kill();
  process.exit();
});
let agent;
server.listen(9000, "127.0.0.1", () => {
  agent = spawn(process.execPath, ["/opt/opscrew-radio-agent/opscrew-radio-agent.mjs"], { stdio: "ignore" });
});
JS
report() {
  docker run --rm --network $id --cap-drop ALL --security-opt no-new-privileges -v "$work/report.mjs:/report.mjs:ro" \
    -e OPSCREW_RADIOSRV_URL=http://127.0.0.1:9000 -e OPSCREW_RADIO_STATION_ID=00000000-0000-4000-8000-000000000000 \
    -e OPSCREW_RADIO_AGENT_TOKEN="$agent" $id /opt/opscrew-radio-agent/node /report.mjs
}
says() { # a status, seconds: what the agent reports by then
  local s got
  for s in $(seq $(($2 / 5))); do got=$(report | grep -o '"status":"[a-z_]*"' | cut -d'"' -f4); [ "$got" = "$1" ] && break; sleep 5; done
  echo "$got"
}
asks() { docker exec $id-web curl -s -m 10 --resolve app:80:127.0.0.1 "http://app$1"; } # as the agent asks AzuraCast
save() { [ -z "${ANSWERS-}" ] || asks "$2" > "$ANSWERS/$1"; }
# As root with Docker's own capabilities, as OpsCrew copies and puts back a folder.
in_folders() { docker run --rm -i "${mounts[@]}" --entrypoint sh $id -c "$1"; }

want "$(web)" healthy "the first start"
want "$(docker inspect $id-web --format '{{.RestartCount}} {{.State.Status}}')" "0 running" "its container"
want "$(docker exec $id-web grep -c OPSCREW_RADIO_AGENT_TOKEN /container.env)" 0 "the agent's token in AzuraCast's environment"
want "$(docker exec $id-web supervisorctl status | grep -vc RUNNING)" "$(docker exec $id-web supervisorctl status | grep -c 'startup.*EXITED')" "programs that don't run, beside the finished startup"

echo "== a station, with two songs"
docker exec $id-web sh -c 'mkdir -p /tmp/music && for n in 1 2; do ffmpeg -loglevel error -f lavfi -i "sine=frequency=$((n * 400)):duration=20" -metadata title="Song $n" -metadata artist=Tester -b:a 128k /tmp/music/$n.mp3; done && chmod -R a+rX /tmp/music'
docker exec -e INIT_MUSIC_PATH=/tmp/music $id-web azuracast_cli azuracast:setup --load-fixtures > "$work/a.log" 2>&1; want "exit $?" "exit 0" "a station is made"
cli azuracast:radio:restart > "$work/a.log" 2>&1; want "exit $?" "exit 0" "the station is started"
# The program that fills AutoDJ's queue does nothing for the first station until it starts again, which
# it does by itself within ten minutes (NowPlayingCommand.php).
docker exec $id-web supervisorctl restart php-nowplaying > /dev/null
want "$(plays 'Song 1' 240)" "plays Song 1" "AutoDJ"
want "$(sound)" sound "the stream"
cli azuracast:radio:restart > "$work/a.log" 2>&1; want "exit $?, $(docker exec $id-web supervisorctl status | grep '^station_.*:' | grep -c RUNNING)" "exit 0, 2" "the station restarts: Icecast and Liquidsoap"

echo "== what the radio agent says"
want "$(says on_air 60)" on_air "a station on the air"
save nowplaying.json /api/nowplaying; save status-json.json /listen/azuratest_radio/status-json.xsl
icecast=$(docker exec $id-web supervisorctl status | awk '/frontend/ { print $1 }')
docker exec $id-web supervisorctl stop "$icecast" > /dev/null; want "exit $?" "exit 0" "its Icecast alone is stopped"
save nowplaying-icecast-stopped.json /api/nowplaying
want "$(docker exec $id-web supervisorctl status | awk '/backend/ { print $2 }'), $(asks /api/nowplaying | grep -o '"is_online":[a-z]*'), $(status web /listen/azuratest_radio/status-json.xsl)" 'RUNNING, "is_online":true, 502' "Liquidsoap, AzuraCast's own word, Icecast's status page"
want "$(says stopped 5)" stopped "a station whose Icecast stopped"
docker exec $id-web supervisorctl start "$icecast" > /dev/null; want "$(says on_air 60)" on_air "after Icecast started again"
in_folders "echo kept > ${folder[uploads]}/kept; echo kept > ${folder[backups]}/kept"

echo "== a snapshot, taken as OpsCrew 0.2.18 does: with AzuraCast stopped, and without the music"
want "$(stops)" "exit 0, MariaDB shut down 1" "it stops by itself, not killed"
docker rm -f -v $id-web > /dev/null
in_folders "tar -C / -cf - ${folder[mysql]} ${folder[uploads]} ${folder[backups]}" > "$work/snapshot.tar" 2> /dev/null
emptied() { in_folders "for f in $*; do find \$f -mindepth 1 -delete; done; find $* -mindepth 1 | wc -l"; }
back() { in_folders 'tar -C / -xpf -' < "$work/snapshot.tar"; }
want "$(web)" healthy "it starts again"
sql 'delete from station_playlists'; want "$(songs)" 0 "a playlist deleted by mistake"
docker stop -t 120 $id-web > /dev/null; docker rm -f -v $id-web > /dev/null
want "$(emptied ${folder[mysql]} ${folder[uploads]} ${folder[backups]})" 0 "files left before the restore"
back
want "$(web), $(songs) songs in the playlist, $(plays 'Song 1' 240), $(sound)" "healthy, 2 songs in the playlist, plays Song 1, sound" "restored on the same server"
want "$(docker exec $id-web cat ${folder[uploads]}/kept ${folder[backups]}/kept | tr '\n' ' ')" "kept kept " "the other folders"
want "$(docker logs $id-web 2>&1 | grep -ci 'crash recovery')" 0 "database repairs"
docker exec $id-web tar -C ${folder[stations]} -cf - azuratest_radio/media > "$work/music.tar"
docker stop -t 120 $id-web > /dev/null; docker rm -f -v $id-web > /dev/null

echo "== the same snapshot on a new server, without the music"
want "$(emptied ${folder[*]})" 0 "files left on the new server"
back
want "$(web)" healthy "restored"
# supervisord reads the stations' programs as it starts, and AzuraCast writes them after that.
sleep 30; want "$(docker exec $id-web supervisorctl status | grep -c '^station_')" 0 "stations started by the first start there"
docker restart -t 120 $id-web > /dev/null; want "$(healthy web /api/status 240), $(sound)" "healthy, sound" "AzuraCast's own message, after a second start"
cli azuracast:media:sync azuratest_radio > /dev/null 2>&1
want "$(songs)" 2 "songs in the playlist while the music is missing"
docker stop -t 120 $id-web > /dev/null; docker rm -f -v $id-web > /dev/null
in_folders "tar -C ${folder[stations]} -xf - && chown -R 1000:1000 ${folder[stations]}/azuratest_radio" < "$work/music.tar"
want "$(web), $(plays 'Song 1' 240), $(songs)" "healthy, plays Song 1, 2" "the music put back while AzuraCast was stopped"
docker exec $id-web rm ${folder[stations]}/azuratest_radio/media/2.mp3
cli azuracast:media:sync azuratest_radio > /dev/null 2>&1
want "$(songs)" 1 "songs in the playlist after a part of the music came back"
finish
