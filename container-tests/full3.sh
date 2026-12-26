#!/bin/bash
# full3.sh <template>: first deploy, use, restart, second release, the core's dump and restore, third release.
set -o pipefail
. $T/lib.sh
t=$1; case $t in
flarum) a="38072 80 /opscrew-health.php /var/www/flarum /var/www/flarum/data";;
wordpress) a="38073 80 /opscrew-health.php /usr/src/wordpress /usr/src/wordpress/wp-content";;
forgejo) a="38074 3000 /api/healthz /var/lib /var/lib/gitea";;
home-assistant) a="38075 8123 /manifest.json / /config";;
icecast) a="38076 8000 /status-json.xsl /var/lib /var/lib/icecast";;
icecast-liquidsoap) a="38077 8000 /status-json.xsl /var/lib /var/lib/icecast";;
jellyfin) a="38078 8096 /health /srv/jellyfin /srv/jellyfin/data";;
ollama) a="38079 11434 / /home/ollama /home/ollama/.ollama";;
pterodactyl) a="38080 8000 /opscrew-health.php /app /app/storage/app";;
stalwart) a="38081 8080 /healthz/live /var/lib /var/lib/stalwart";;
uptime-kuma) a="38082 3001 /api/entry-page /app /app/data";; esac
set -- $a; port=$1 web=$2 path=$3 wd=$4; shift 4
render tfd-$t $t $port $web; [ $t = pterodactyl ] && sed -i "s/^RECAPTCHA_ENABLED=.*/RECAPTCHA_ENABLED=false/" app.env; C=$(docker compose --profile '*' config --services | sort)
H=$(grep -m1 '^domain:\|^  hostname:' $TREE/templates/$t/sample-inputs.yaml | sed 's/.*: *//;s/"//g')
D=$(echo "$C" | grep -x "db\|mariadb\|mysql"); K=$(tr -d '\r' < companions.txt)
W=$(echo "$C" | grep -vx "app\|app-proxy\|release\|db\|mariadb\|mysql"); for k in $K; do W=$(echo "$W" | grep -vx "$k"); done
echo "host $H database ${D:-none} companions ${K:-none} workers" ${W:-none} "all" $C
release() { echo "$C" | grep -qx release || return 0; S=$(date +%s); docker compose --profile '*' run --rm --no-deps -T release < /dev/null > release.log 2>&1; r=$?; echo "release exit $r, $(($(date +%s)-S)) s: $(grep -v Container release.log | tail -1 | cut -c1-160)"; [ $r = 0 ] || { tail -25 release.log | cut -c1-300; return 1; }; }
up() { S=$(date +%s); docker compose up -d --no-deps "$@" app > up.log 2>&1 || cat up.log
  for i in $(seq 1 60); do code=$(curl -s -m 5 -o /dev/null -w '%{http_code}' -H "Host: $H" -H 'X-Forwarded-Proto: https' http://127.0.0.1:$port$path || true); [ "$code" = 200 ] && break; [ $(($(date +%s)-S)) -ge 60 ] && break; sleep 1; done
  echo "health $code after $(($(date +%s)-S)) s; $(docker inspect tfd-$t-app-1 --format '{{.State.Status}} restarts {{.RestartCount}}')"; if [ "$code" != 200 ]; then docker compose logs --no-log-prefix --tail 30 app 2>&1 | sed 's/password: .*/password: (hidden)/' | cut -c1-300; return 1; fi
  for w in $W; do docker compose up -d --no-deps "$@" $w > up.log 2>&1 || cat up.log; done; }
music() { mkdir -p $T/run/song/music; python3 -c 'import sys; sys.stdout.buffer.write((b"\xff\xfb\x90\x64" + b"\0" * 413) * 7000)' > $T/run/song/music/song.mp3; docker compose cp $T/run/song/music liquidsoap:/var/lib/liquidsoap/ 2>&1 | tail -1; docker compose restart liquidsoap > /dev/null 2>&1; }
use() { python3 -I $T/verify.py $t $port $H $1; }
say "$t images"; [ -z "$D$K" ] || docker compose pull -q $D $K 2>/dev/null; build "$*" "$wd" > /dev/null || exit 9
sh companions.sh; [ -z "$D" ] || { say database; docker compose up -d --no-deps --wait $D 2>&1 | tail -1; init; }
say "first deploy"; release && { [ -z "$K" ] || docker compose up -d --no-deps $K 2>&1 | tail -1; } && { [ $t != icecast-liquidsoap ] || music; } && up && use write && stats || BAD=1
if [ -z "$BAD" ]; then say "restart"; docker compose restart $D $K app $W > /dev/null 2>&1; up && use check
say "second release, over the data"; printf 'FROM tfd-%s:base\nLABEL second=release\n' $t | cat - <(tail -n +2 $T/run/tfd-$t.seal) | docker build -q -t tfd-$t:test - > /dev/null; release && up --force-recreate && use check; fi
if [ -n "$D" ] && [ -z "$BAD" ]; then say "the core's dump and restore, then a third release"; docker compose stop app $W > /dev/null 2>&1
if [ $D = db ]; then PW=$(docker compose exec -T db printenv POSTGRES_PASSWORD | tr -d '\r'); export PGPASSWORD=$PW
docker compose exec -T -e PGPASSWORD db pg_dump -h db -U app -Fc -f /tmp/d.dump app; docker compose exec -T -e PGPASSWORD db sh < $T/l-load.sh; echo "restore exit $?"; unset PGPASSWORD
else c=mariadb d=mariadb-dump v=MARIADB_ROOT_PASSWORD; [ $D = mysql ] && c=mysql d=mysqldump v=MYSQL_ROOT_PASSWORD
docker compose exec -T $D sh -c "export MYSQL_PWD=\"\$$v\"; $d -h $D -u root --single-transaction --routines --events --triggers --no-tablespaces app > /tmp/d.sql && $c -h $D -u root -e 'DROP DATABASE IF EXISTS app; CREATE DATABASE app' && $c -h $D -u root app < /tmp/d.sql"; echo "restore exit $?"; fi
up --force-recreate && use check; init; release && up --force-recreate && use check; fi
say "logs"; for s in app $W $K; do echo "$s: $(docker inspect tfd-$t-$s-1 --format '{{.State.Status}} restarts {{.RestartCount}}')"; docker compose logs --no-log-prefix $s 2>&1 | grep -i "denied\|not permitted\|must be owner\|fatal\|exception\|read-only file" | cut -c1-240 | sort | uniq -c | sort -rn | head -6; done
if [ "$D" = db ]; then q() { docker compose exec -T db psql -U app -d app -Atc "$1"; }; docker compose logs --no-log-prefix db 2>&1 | grep -A1 "ERROR" | cut -c32-230 | sort | uniq -c | sort -rn | head -10; echo "tables by owner: $(q "select tableowner||' '||count(*) from pg_tables where schemaname not in ('pg_catalog','information_schema') group by tableowner" | tr '\n' ';')"; fi
say "$t end"
