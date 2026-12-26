#!/bin/bash
# Stalwart's release command, and Stalwart behind OpsCrew's two proxies, Caddy and kamal-proxy, as
# OpsCrew 0.2.17 runs them.
kept=/var/lib/stalwart
command="flock $kept/.opscrew-setup.lock /opt/opscrew-mail-agent/node /opt/opscrew-mail-agent/opscrew-setup.mjs"
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
first=$(made) figures=$(made) agent=$(made)
host=mail.example.com user=admin@example.com port=8080
settings=(-e STALWART_HOSTNAME=$host -e OPSCREW_MAIL_DOMAIN=example.com -e STALWART_ADMIN_PASSWORD="$first"
  -e OPSCREW_MAIL_METRICS_USER=opscrew -e OPSCREW_MAIL_METRICS_PASS="$figures" -e OPSCREW_MAIL_AGENT_TOKEN="$agent")
curl_image=docker.io/curlimages/curl:8.17.0
new() { files "find $kept -mindepth 1 -delete"; }
state() { echo "set up $(files "test -s $kept/config.json && test ! -e $kept/opscrew-setup && echo yes")"; }
web() { docker rm -f -v $id-web > /dev/null 2>&1; app web -d > /dev/null; healthy web /healthz/live 60; }
signs_in() { status web /jmap/session -u "$user:$1"; }
good="exit 0, set up yes"

release a; want "exit $?, $(state)" "$good" "a new folder"
want "$(grep -c "$first\|$figures" "$work/a.log")" 0 "passwords in the release's output"
release a; want "exit $?, $(state), $(said 'already set up')" "$good, 1" "a second release"
want "$(web)" healthy "the app"
want "$(docker inspect $id-web --format '{{.RestartCount}} {{.State.Status}}')" "0 running" "its container"
want "$(docker logs $id-web 2>&1 | grep -c 'bootstrap mode')" 0 "starts in setup mode"
want "$(signs_in "$first") $(signs_in wrong)" "200 401" "the administrator signs in, another password doesn't"
want "$(status web /metrics/prometheus) $(status web /metrics/prometheus -u "opscrew:$figures")" "401 200" "the figures without and with their password"
want "$(docker exec $id-web cat /proc/1/environ | tr '\0' '\n' | grep -c 'AGENT_TOKEN\|ADMIN_PASSWORD')" 0 "secrets of others in Stalwart's environment"

echo "== behind the proxies"
docker network create --subnet 10.213.77.0/24 $id-edge > /dev/null || exit 1
cat > "$work/Caddyfile" <<C
$host {
	tls internal
	encode zstd gzip
	reverse_proxy kamal-proxy:80 {
		flush_interval -1
	}
	header {
		Strict-Transport-Security "max-age=31536000; includeSubDomains"
		-Server
		-X-Powered-By
	}
}
C
docker run -d --name $id-kamal --network $id --network-alias kamal-proxy docker.io/basecamp/kamal-proxy:v0.10.4 > /dev/null
docker create --name $id-caddy --network $id-edge --ip 10.213.77.2 docker.io/library/caddy:2.11.7-alpine > /dev/null
docker network connect $id $id-caddy
docker cp -q "$work/Caddyfile" $id-caddy:/etc/caddy/Caddyfile && docker start $id-caddy > /dev/null
sleep 3
docker exec $id-kamal kamal-proxy deploy app --target $id-web:$port --host $host --health-check-path /healthz/live \
  --deploy-timeout 60s --drain-timeout 30s --target-timeout 300s || failed=1
visit() { # a visitor's address, path, then curl options: the HTTP status
  local from=$1 path=$2; shift 2
  docker run --rm --network $id-edge --ip $from $curl_image -s -k -m 15 -o /dev/null -w '%{http_code}' \
    --resolve $host:443:10.213.77.2 "$@" "https://$host$path"
}
for _ in $(seq 20); do [ "$(visit 10.213.77.20 /healthz/live)" = 200 ] && break; sleep 1; done
want "$(visit 10.213.77.20 /jmap/session -u "$user:$first")" 200 "the administrator signs in at the https address"
want "$(visit 10.213.77.20 /admin/ -L)" 200 "the admin page"
visit 10.213.77.10 /wp-login.php > /dev/null # Stalwart bans this visitor's address.
want "$(visit 10.213.77.10 /healthz/live)" 403 "a banned address"
want "$(visit 10.213.77.20 /healthz/live)" 200 "another address"
want "$(visit 10.213.77.10 /healthz/live -H 'X-Forwarded-For: 10.213.77.20')" 403 "a banned address that names another"
want "$(visit 10.213.77.20 /healthz/live -H 'X-Forwarded-For: 10.213.77.10')" 200 "another address that names the banned one"
want "$(visit 10.213.77.10 /healthz/live -H 'X-Forwarded-For: 10.213.77.20, 10.213.77.20, 10.213.77.20')" 403 "a banned address that names several"
want "$(visit 10.213.77.10 /healthz/live -H 'Forwarded: for=10.213.77.20')" 403 "a banned address with another header"
want "$(status web /healthz/live)" 200 "the health check"

echo "== mail"
mail() { docker run --rm -i --network $id $curl_image -s -k -m 30 "$@" 2>&1; }
letter() { printf 'From: <%s>\r\nTo: <%s>\r\nSubject: kept letter\r\n\r\nHello.\r\n' "$user" "$user"; }
want "$(letter | mail -v "smtp://$id-web:25" --mail-from someone@other.example.net --mail-rcpt someone@example.org -T - | grep -c '^< 55[0-9]')" 1 "relaying for a stranger is refused"
letter | mail "smtps://$id-web:465" -u "$user:$first" --mail-from $user --mail-rcpt $user -T - > /dev/null; want "exit $?" "exit 0" "the administrator sends a letter"
letters() { mail "imaps://$id-web:993/INBOX" -u "$user:$first" -X 'SEARCH SUBJECT "kept letter"' | tr -d '\r' | grep -c 'SEARCH [0-9]'; }
for _ in $(seq 20); do [ "$(letters)" = 1 ] && break; sleep 1; done
want "$(letters)" 1 "it arrives, read over IMAP"
mail "imaps://$id-web:993/" -u "$user:wrong" > /dev/null; want "exit $?" "exit 67" "IMAP with another password"
for p in 25 465 993 995 4190; do
  docker exec $id-web bash -c "exec 3<> /dev/tcp/127.0.0.1/$p" 2> /dev/null; want $? 0 "port $p listens"
done
docker restart $id-web > /dev/null; want "$(healthy web /healthz/live 60), $(letters)" "healthy, 1" "a restart keeps it"

echo "== a snapshot"
docker rm -f -v $id-web > /dev/null
files "tar -C $kept -cf - ." > "$work/snapshot.tar"; new
app files --rm -i --entrypoint sh -- -c "tar -C $kept -xf -" < "$work/snapshot.tar"
release a; want "exit $?, $(state), $(web), $(letters), $(signs_in "$first")" "$good, healthy, 1, 200" "restored"
docker rm -f -v $id-web > /dev/null

echo "== stopped, twice at once, refused"
for s in 0.3 0.7 1 1.5 2 2.5 3 4 5 7; do
  new; stopped $s; was="ended with $ended, $(state)"
  release a; want "exit $?, $(state)" "$good" "stopped after $s s ($was)"
done
want "$(web), $(signs_in "$first")" "healthy, 200" "the administrator signs in after a stopped setup"
docker rm -f -v $id-web > /dev/null
new; release b & p=$!; release a; second=$?; wait $p
want "exits $? and $second, $(state)" "exits 0 and 0, set up yes" "two releases at the same time"
new; release a -e STALWART_ADMIN_PASSWORD=; want "exit $?, $(said 'STALWART_ADMIN_PASSWORD is empty')" "exit 1, 1" "no password"
files "echo x > $kept/theirs"; release a; want "exit $?, $(said 'nothing was changed'), $(files "cat $kept/theirs")" "exit 1, 1, x" "files without a config.json"
finish
