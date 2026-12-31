#!/bin/bash
# Icecast with Liquidsoap: the station page behind OpsCrew's proxies, with Liquidsoap and Icecast as
# OpsCrew starts them. One listener stays connected through everything up to the redeploy, for more
# than five minutes, while files are uploaded and tracks skipped. Takes about ten minutes.
kept=/var/lib/icecast
command=
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
source=$(made) relay=$(made) admin=$(made) key=$(made) dj=$(made) secret=$(made)
music=/var/lib/liquidsoap
settings=(-v "$id-liquidsoap:$music" -e ICECAST_HOSTNAME=radio.example.com -e ICECAST_ADMIN_EMAIL=owner@example.com
  -e ICECAST_SOURCE_PASSWORD="$source" -e ICECAST_RELAY_PASSWORD="$relay" -e ICECAST_ADMIN_PASSWORD="$admin"
  -e STATION_PAGE_PASSWORD="$key" -e STATION_CONTROL_SECRET="$secret" -e STATION_DJ_PASSWORD="$dj")
port=8000
# OpsCrew's seal gives the kept folders to the image's user (template.yaml's `storage`).
docker run --rm -v $id-liquidsoap:$music --user 0 --entrypoint sh $id -c "chown 1000:999 $music" || exit 1

# What template.yaml's companion and its worker `studio` run.
mapfile -t script < <(sed -n "/^    command:\r\?$/,/^#/ s/^      - \(['\"]\)\(.*\)\1\r\?$/\2/p" "$here/template.yaml")
studio=$(sed -n '/^  - name: studio/,/^    memoryMb/ s/^    command: //p' "$here/template.yaml" | tr -d '\r')
player() { # `docker run` options: Liquidsoap, as the companion
  docker run -d --name $id-liquidsoap --network $id --network-alias liquidsoap --cap-drop ALL --security-opt no-new-privileges \
    --memory 512m --memory-swap 512m -v $id-liquidsoap:$music -e ICECAST_SOURCE_PASSWORD="$source" \
    -e STATION_CONTROL_SECRET="$secret" -e STATION_DJ_PASSWORD="$dj" "$@" "$(image liquidsoap)" "${script[@]}" > /dev/null
}
web() { app web -d --network-alias app --memory 256m --memory-swap 256m "$@" > /dev/null; }
player -e STATION_LIVE_DJ=false; web
app studio -d --network-alias studio --memory 128m --memory-swap 128m -- sh -c "$studio" > /dev/null
want "$(healthy web /status-json.xsl 60)" healthy "a new folder"
proxies radio.example.com /status-json.xsl

# The owner's browser, on the internet.
docker run -d --name $id-owner --network $id-edge --ip 203.0.113.60 --entrypoint sleep docker.io/curlimages/curl:8.17.0 1d > /dev/null
owner() { docker exec -i $id-owner "$@"; }
ask() { # path, then curl options: the answer, with the owner's cookie and the page's own headers
  local path=$1; shift
  owner curl -s -k -m 600 --resolve $host:443:203.0.113.2 -b /tmp/jar -c /tmp/jar -H "Origin: https://$host" \
    -H "X-Station-Token: ${ticket:-}" "$@" "https://$host$path"
}
code() { ask "$@" -o /dev/null -w '%{http_code}'; }
said_json() { sed -n "s/.*\"$1\":\"\?\([^\",}]*\).*/\1/p"; }
json='Content-Type: application/json'
login() { printf '{"%s":"%s"}' password "$1"; }
upload() { # a file of the owner's, its name on the station, then curl options
  local file=$1 name=$2; shift 2
  code "/studio/api/files?folder=${folder:-music}&name=$name" -X POST -H 'Content-Type: application/octet-stream' -T "/tmp/$file" "$@"
}
noise() { # name, seconds: a WAV file of quiet noise, 8,000 bytes a second
  local bytes=$(($2 * 8000))
  le() { printf '\\x%02x\\x%02x\\x%02x\\x%02x' $(($1 & 255)) $(($1 >> 8 & 255)) $(($1 >> 16 & 255)) $(($1 >> 24 & 255)); }
  owner sh -c "{ printf 'RIFF$(le $((bytes + 36)))WAVEfmt $(le 16)\\x01\\x00\\x01\\x00$(le 8000)$(le 8000)\\x01\\x00\\x08\\x00data$(le $bytes)'; head -c $bytes /dev/urandom; } > '/tmp/$1'"
}
playing() { ask /studio/api/now | said_json file; }
becomes() { # a file's name, seconds: how it went until the page says that file plays
  local s; for s in $(seq "$2"); do [ "$(playing)" = "$1" ] && { echo "on the air"; return; }; sleep 1; done
  echo "not on the air, but $(playing)"
}

# Signing in.
want "$(code /studio/)" 200 "the page"
want "$(at=$direct page 61 /studio/ -o /dev/null -w '%{http_code}')" 200 "the page behind Caddy alone"
want "$(code '/studio/api/files?folder=music')" 401 "the files, signed out"
guess() { visit 70 /studio/api/sign-in -H "Origin: https://$host" -H "$json" "$@"; }
for n in 1 2 3 4 5 6 7 8 9 10; do last_guess=$(guess -d "$(login wrong)" -H "X-Forwarded-For: 198.51.100.$n"); done
want "$last_guess" 401 "the tenth wrong password"
want "$(guess -d "$(login "$key")" -H 'X-Forwarded-For: 198.51.100.99' -H 'Forwarded: for=198.51.100.99')" 429 \
  "the eleventh try, with a forged address"
ticket=$(ask /studio/api/sign-in -H "$json" -d "$(login "$key")" | said_json token)
want "${#ticket}" 43 "the owner signs in meanwhile, from another address"
want "$(owner grep -c '#HttpOnly_radio.example.com.*/studio/.*TRUE.*__Secure-station' /tmp/jar)" 1 "the cookie, for /studio/ over HTTPS only"
want "$(code /studio/api/skip -X POST -H 'X-Station-Token: x')" 403 "a change without the page's token"

# A folder made over SSH, and sign-ins that never finish.
as_root() { docker run --rm -v $id-liquidsoap:$music --user 0 --entrypoint sh $id -c "$1"; }
check() { ask /studio/api/check -H "$json" -d '{"folder":"music","name":"a.mp3","size":4000,"start":"SUQz"}'; }
as_root "chown 0:0 $music/music"
want "$(check | said_json code)" not-writable "before an upload to a folder of root's"
as_root "chown -R 1000:999 $music"
want "$(check)" "{}" "once it is handed over, without a restart"
docker run -d --name $id-slow --network $id-edge --ip 203.0.113.71 --entrypoint /opt/opscrew-radio-agent/node $id -e '
  const to = { host: "203.0.113.2", port: 443, servername: "radio.example.com", rejectUnauthorized: false };
  const request = "POST /studio/api/sign-in HTTP/1.1\r\nHost: radio.example.com\r\nOrigin: https://radio.example.com\r\n" +
    "Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{";
  for (let n = 0; n < 120; n++) {
    const socket = require("node:tls").connect(to, () => socket.write(request)).on("error", () => {});
  }
  setTimeout(() => {}, 90_000);' > /dev/null
sleep 3; began=$SECONDS
owner_signs_in() { visit 72 /studio/api/sign-in -m 5 -H "Origin: https://$host" -H "$json" -d "$(login "$key")"; }
meanwhile=$(owner_signs_in); last=$meanwhile
while [ "$last" != 200 ] && [ $((SECONDS - began)) -lt 15 ]; do sleep 1; last=$(owner_signs_in); done
want "$last" 200 "the owner signs in $((SECONDS - began)) s after 120 sign-ins that never finish (at first: $meanwhile)"
want "$(visit 72 /status-json.xsl)" 200 "Icecast meanwhile"
docker rm -f $id-slow > /dev/null

# Uploads, and what is on the air.
noise fallback.wav 20; noise song.wav 40; noise library.wav 2600
owner sh -c 'echo "<?php phpinfo();" > /tmp/script.mp3'
want "$(folder=fallback upload fallback.wav fallback.wav)" 201 "a file for the fallback folder"
want "$(becomes fallback.wav 75)" "on the air" "the fallback audio within 75 s"
owner sh -c "curl -s -k -N --resolve $host:443:203.0.113.2 https://$host/radio.mp3 -w '%{http_code} after %{time_total} s' -o /tmp/heard > /tmp/listener 2>&1" &
heard() { owner sh -c 'pgrep -f heard > /dev/null && echo connected || cat /tmp/listener'; }
listening=$SECONDS
want "$(upload script.mp3 script.mp3)" 415 "a file that isn't audio"
want "$(upload song.wav ..%2Fsong.wav)" 400 "a name with a path"
want "$(upload song.wav "%3Cb%3E%27a%27%20%26%20%22%C3%B6%22%23%25.wav")" 201 "a name full of odd characters"
want "$(becomes "<b>'a' & \\" 90)" "on the air" "that file within 90 s" # cut at its quotation mark
want "$(upload song.wav song.wav), $(upload song.wav song.wav)" "201, 409" "a file, and one more of its name"
owner timeout 4 curl -s -k --resolve $host:443:203.0.113.2 -b /tmp/jar -H "Origin: https://$host" -H "X-Station-Token: $ticket" \
  -X POST -T /tmp/library.wav --limit-rate 200k "https://$host/studio/api/files?folder=music&name=cut.wav" > /dev/null
sleep 2
in_music() { docker exec $id-studio sh -c "cd $music; $1"; }
want "$(in_music 'ls -A .uploads | wc -l'), $(in_music 'ls music | wc -l')" "0, 2" "an upload cut in the middle leaves nothing"
want "$(in_music 'stat -c %a music/song.wav')" 644 "readable by the player"
upload library.wav library.wav --limit-rate 60k > "$work/slow" & slow=$!
sleep 65 # so that the player has found song.wav too
for n in 1 2 3; do
  before=$(playing); want "$(code /studio/api/skip -X POST)" 200 "skip $n during a long upload"; sleep 3
  [ "$(playing)" = "$before" ] || changed=yes
  sleep 17
done
want "${changed:-no}" yes "another track plays after a skip"
wait $slow; want "$(cat "$work/slow")" 201 "an upload of more than five minutes"
want "$(heard)" connected "the listener after $((SECONDS - listening)) s"
rate=$(($(owner stat -c %s /tmp/heard) / (SECONDS - listening)))
want "$([ $rate -gt 14000 ] && echo all)" all "what it heard of 16,000 bytes a second: $rate"

# Encoders and listeners reach Icecast as before.
encoder() { # request line, password, more headers: Icecast's first answer
  printf '%s\r\nHost: app\r\nAuthorization: Basic %s\r\nContent-Type: audio/mpeg\r\n%b\r\n' "$1" "$(printf 'source:%s' "$2" | base64 -w 0)" "${3:-}" |
    docker run --rm -i --network $id --entrypoint sh docker.io/curlimages/curl:8.17.0 -c '(cat; sleep 3) | timeout 5 nc app 8000' 2> /dev/null | awk 'NR == 1 { print $2 }'
}
want "$(encoder 'SOURCE /dj.mp3 HTTP/1.0' wrong)" 401 "SOURCE with another password"
want "$(encoder 'SOURCE /dj.mp3 HTTP/1.0' "$source")" 200 "SOURCE with the password"
want "$(encoder 'PUT /dj.mp3 HTTP/1.1' wrong 'Expect: 100-continue\r\n')" 401 "PUT with another password"
want "$(encoder 'PUT /dj.mp3 HTTP/1.1' "$source" 'Expect: 100-continue\r\n')" 100 "PUT with the password"
want "$(visit 62 /admin/), $(visit 62 /admin/stats -u "admin:$admin"), $(status web /admin.cgi)" "404, 404, 404" "the admin pages"
visit 63 /radio.mp3 -m 3 -H 'X-Forwarded-For: 198.51.100.5' > /dev/null
at=$direct visit 64 /radio.mp3 -m 3 -H 'X-Forwarded-For: 198.51.100.5' > /dev/null
sleep 2
logged() { docker exec $id-web grep -c "^$1 .*GET /radio.mp3" /var/lib/icecast/logs/access.log; }
want "$(logged 203.0.113.63), $(logged 203.0.113.64), $(logged 198.51.100.5)" "1, 1, 0" "the listeners' own addresses in the access log"

# A live DJ, whose program is another Liquidsoap.
docker rm -f $id-liquidsoap > /dev/null; player -e STATION_LIVE_DJ=true
on_air() { docker run -d --name $id-dj --network $id "$(image liquidsoap)" "output.icecast(%mp3, host=\"liquidsoap\", port=8005, password=\"$1\", mount=\"/live\", sine())" > /dev/null; }
live() { # wanted, seconds
  local s; for s in $(seq "$2"); do [ "$(ask /studio/api/now | said_json djLive)" = "$1" ] && { echo "$1"; return; }; sleep 1; done; echo "not $1"
}
want "$(becomes library.wav 5 > /dev/null; live false 60)" false "the live input is on, with no DJ"
on_air "$source"; want "$(live true 20)" "not true" "a DJ with the source password"; docker rm -f $id-dj > /dev/null
on_air "$dj"; want "$(live true 40)" true "a DJ with the DJ's password"
docker pause $id-dj > /dev/null # so that it can't connect again
want "$(code /studio/api/disconnect-dj -X POST), $(live false 10)" "200, false" "the DJ is disconnected"
docker rm -f $id-dj > /dev/null

# What stays after a redeploy: another container, with room for few listeners.
peak() { # container: its highest use, the disk's cache included, and its programs' own memory now (cgroup 2, then 1)
  docker exec $id-$1 sh -c 'cd /sys/fs/cgroup; most=$(cat memory.peak memory/memory.max_usage_in_bytes 2> /dev/null)
    own=$(cat memory.stat memory/memory.stat 2> /dev/null | sed -n -e "s/^anon //p" -e "s/^total_rss //p")
    echo "$((${most:-0} >> 20)) MiB at most, $((${own:-0} >> 20)) MiB of its own now"'
}
echo "     memory: Icecast and HAProxy $(peak web), the page $(peak studio), Liquidsoap $(peak liquidsoap)"
stops web; stops studio
docker rm $id-web > /dev/null; docker start $id-studio > /dev/null
web -e ICECAST_MAX_CLIENTS=6; want "$(healthy web /status-json.xsl 60)" healthy "after a redeploy"
want "$(code '/studio/api/files?folder=music')" 401 "the old session after a restart"
want "$(in_music 'ls music fallback | wc -l')" 7 "the files after it" # three and one, and `ls`'s two headings and a gap
for _ in $(seq 60); do [ "$(ask /status-json.xsl | grep -c radio.mp3)" = 1 ] && break; sleep 1; done
want "$(ask /status-json.xsl | grep -c radio.mp3)" 1 "Liquidsoap connects again"
owner sh -c "for n in 1 2 3 4 5 6 7 8 9 10; do curl -s -k -m 8 --resolve $host:443:203.0.113.2 https://$host/radio.mp3 -o /dev/null -w '%{http_code}\n' & done; wait" > "$work/many"
want "$(grep -c 200 "$work/many"), $(grep -cv 200 "$work/many")" "5, 5" "ten listeners at once with room for six clients, Liquidsoap one of them"
logs=$(for name in web studio liquidsoap; do docker logs $id-$name 2>&1; done)
want "$(grep -cF -e "$source" -e "$relay" -e "$admin" -e "$key" -e "$secret" -e "$dj" <<< "$logs")" 0 "passwords in the logs"
finish
