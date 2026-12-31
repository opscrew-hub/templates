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
half() { files "test -e $kept/opscrew-setup"; }
state() { echo "set up $(files "test -s $kept/config.json && test ! -e $kept/opscrew-setup && echo yes")"; }
web() { docker rm -f -v $id-web > /dev/null 2>&1; app web -d > /dev/null; healthy web /healthz/live 60; }
signs_in() { status web /jmap/session -u "$user:$1"; }
good="exit 0, set up yes"

release a; want "exit $?, $(state)" "$good" "a new folder"
want "$(grep -c "$first\|$figures" "$work/a.log")" 0 "passwords in the release's output"
release a; want "exit $?, $(state), $(said 'already set up')" "$good, 1" "a second release"
release a -e STALWART_ADMIN_PASSWORD=; want "exit $?, $(said 'already set up')" "exit 0, 1" "a finished folder, no password"
want "$(web)" healthy "the app"
want "$(docker inspect $id-web --format '{{.RestartCount}} {{.State.Status}}')" "0 running" "its container"
want "$(docker logs $id-web 2>&1 | grep -c 'bootstrap mode')" 0 "starts in setup mode"
want "$(signs_in "$first") $(signs_in wrong)" "200 401" "the administrator signs in, another password doesn't"
want "$(status web /metrics/prometheus) $(status web /metrics/prometheus -u "opscrew:$figures")" "401 200" "the figures without and with their password"
want "$(docker exec $id-web cat /proc/1/environ | tr '\0' '\n' | grep -c 'AGENT_TOKEN\|ADMIN_PASSWORD')" 0 "secrets of others in Stalwart's environment"

echo "== behind the proxies"
proxies $host /healthz/live
want "$(visit 20 /jmap/session -u "$user:$first")" 200 "the administrator signs in at the https address"
want "$(visit 20 /admin/ -L)" 200 "the admin page"
visit 10 /wp-login.php > /dev/null # From here on, 10 is a banned address.
want "$(visit 10 /healthz/live)" 403 "a banned address"
want "$(visit 20 /healthz/live)" 200 "another address"
want "$(visit 10 /healthz/live -H 'X-Forwarded-For: 203.0.113.20')" 403 "a banned address that names another"
want "$(visit 20 /healthz/live -H 'X-Forwarded-For: 203.0.113.10')" 200 "another address that names the banned one"
want "$(visit 10 /healthz/live -H 'X-Forwarded-For: 203.0.113.20, 203.0.113.20, 203.0.113.20')" 403 "a banned address that names several"
want "$(visit 10 /healthz/live -H 'Forwarded: for=203.0.113.20')" 403 "a banned address with another header"
want "$(status web /healthz/live)" 200 "the health check"
api() { # a method and its arguments, as the administrator
  docker run --rm --network container:$id-web $curl_image -s -m 30 -u "$user:$first" -H 'Content-Type: application/json' \
    -d "{\"using\":[\"urn:ietf:params:jmap:core\",\"urn:stalwart:jmap\"],\"methodCalls\":[[\"$1\",$2,\"0\"]]}" http://127.0.0.1:$port/jmap
}
ban=$(api x:BlockedIp/query '{}' | grep -o '"ids":\["[^"]*"\]' | cut -d'"' -f4)
want "$(api x:BlockedIp/get "{\"ids\":[\"$ban\"]}" | grep -o '203\.0\.113\.[0-9]*')" 203.0.113.10 "the only ban"
want "$(api x:BlockedIp/set "{\"destroy\":[\"$ban\"]}" | grep -c "\"destroyed\":\[\"$ban\"\]")" 1 "the ban, deleted"
want "$(api x:Action/set '{"create":{"a":{"@type":"ReloadBlockedIps"}}}' | grep -c '"created":{"a"')" 1 "the blocked addresses, reloaded"
want "$(visit 10 /healthz/live)" 200 "the address after its ban is lifted"

echo "== mail"
mail() { docker run --rm -i --network $id $curl_image -s -k -m 30 "$@" 2>&1; }
letter() { printf 'From: <%s>\r\nTo: <%s>\r\nSubject: kept letter\r\n\r\nHello.\r\n' "$user" "$user"; }
# The address's path is the name curl greets with; Stalwart refuses one without a dot.
want "$(letter | mail -v "smtp://$id-web:25/other.example.net" --mail-from someone@other.example.net --mail-rcpt someone@example.org -T - | tr -d '\r' | grep '^< [45]')" \
  "< 550 5.7.1 Relay not allowed." "relaying for a stranger is refused"
letter | mail "smtps://$id-web:465" -u "$user:$first" --mail-from $user --mail-rcpt $user -T - > /dev/null; want "exit $?" "exit 0" "the administrator sends a letter"
letters() { mail "imaps://$id-web:993/INBOX" -u "$user:$first" -X 'SEARCH SUBJECT "kept letter"' | tr -d '\r' | grep -c 'SEARCH [0-9]'; }
for _ in $(seq 20); do [ "$(letters)" = 1 ] && break; sleep 1; done
want "$(letters)" 1 "it arrives, read over IMAP"
mail "imaps://$id-web:993/" -u "$user:wrong" > /dev/null; want "exit $?" "exit 67" "IMAP with another password"
for p in 25 465 993 995 4190; do
  docker exec $id-web bash -c "exec 3<> /dev/tcp/127.0.0.1/$p" 2> /dev/null; want $? 0 "port $p listens"
done
docker restart $id-web > /dev/null; want "$(healthy web /healthz/live 60), $(letters)" "healthy, 1" "a restart keeps it"

echo "== a snapshot, taken as OpsCrew 0.2.18 does: with Stalwart stopped"
docker stop -t 120 $id-web > /dev/null; want "exit $(docker inspect $id-web --format '{{.State.ExitCode}}')" "exit 0" "it stops by itself, not killed"
docker rm -f -v $id-web > /dev/null
files "tar -C $kept -cf - ." > "$work/snapshot.tar"; no_files
app files --rm -i --entrypoint sh -- -c "tar -C $kept -xf -" < "$work/snapshot.tar"
release a; want "exit $?, $(state), $(web), $(letters), $(signs_in "$first")" "$good, healthy, 1, 200" "restored"
docker rm -f -v $id-web > /dev/null

echo "== stopped, twice at once, refused"
for s in 0.3 0.7 1 1.5 2 2.5 3 4 5 7; do
  no_files; stopped $s; was="ended with $ended, $(state)"
  release a; want "exit $?, $(state)" "$good" "stopped after $s s ($was)"
done
hit
want "$(web), $(signs_in "$first")" "healthy, 200" "the administrator signs in after a stopped setup"
docker rm -f -v $id-web > /dev/null
no_files; release b & p=$!; release a; second=$?; wait $p
want "exits $? and $second, $(state)" "exits 0 and 0, set up yes" "two releases at the same time"
no_files; release a -e STALWART_ADMIN_PASSWORD=; want "exit $?, $(said 'STALWART_ADMIN_PASSWORD is empty')" "exit 1, 1" "no password"
files "echo x > $kept/theirs"; release a; want "exit $?, $(said 'nothing was changed'), $(files "cat $kept/theirs")" "exit 1, 1, x" "files without a config.json"
finish
