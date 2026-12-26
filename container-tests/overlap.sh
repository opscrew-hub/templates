# overlap.sh <template> <web port> <old port> <health path> <host>: as the core's rolling switch does,
# a second copy starts beside the running one, must be healthy within 60 s, then the first one stops.
. $T/lib.sh; t=$1; export COMPOSE_PROJECT_NAME=tfd-$t; cd $OPSCREW_APPS_DIR/tfd-$t
say "$t: a second copy beside the running one"
docker compose run -d --no-deps --use-aliases --name tfd-$t-second -p 127.0.0.1:38099:$2 app > /dev/null 2>&1; S=$(date +%s)
g() { curl -s -m 5 -o /dev/null -w '%{http_code}' -H "Host: $5" -H 'X-Forwarded-Proto: https' http://127.0.0.1:$1$4; }
for i in $(seq 1 60); do c=$(g 38099 - - $4 $5); [ "$c" = 200 ] && break; [ $(($(date +%s)-S)) -ge 60 ] && break; sleep 1; done
echo "second copy: health $c after $(($(date +%s)-S)) s; $(docker inspect tfd-$t-second --format '{{.State.Status}} exit {{.State.ExitCode}} restarts {{.RestartCount}}'); first copy: health $(g $3 - - $4 $5)"
docker logs tfd-$t-second 2>&1 | grep -i "error\|lock\|fatal\|already\|busy" | tail -8 | cut -c1-260
say "both running, the first is used"; python3 -I $T/verify.py $t $3 $5 check 2>&1 | cut -c1-200
[ "$c" = 200 ] && { say "the first stops, the second is used"; docker compose stop -t 30 app > /dev/null 2>&1; python3 -I $T/verify.py $t 38099 $5 check 2>&1 | cut -c1-200; docker logs tfd-$t-second 2>&1 | grep -i "error\|lock\|fatal\|malformed\|busy" | tail -8 | cut -c1-260; docker compose start app > /dev/null 2>&1; }
docker rm -f -v tfd-$t-second > /dev/null
