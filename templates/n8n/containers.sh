#!/bin/bash
# n8n's release command: the first owner, whose names n8n takes only up to 32 characters, and a second
# release. Then the app reads the visitor's address behind OpsCrew's proxies: its limit on password
# resets, 20 in five minutes, counts each address alone.
kept=/home/node/.n8n
command=/usr/local/bin/opscrew-release.sh
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
key=$(made) first=Aa1$(made)
settings=(-e DATABASE_URL="postgres://app:$db@db:5432/app" -e N8N_ENCRYPTION_KEY="$key" -e N8N_HOST=n8n.example.com
  -e N8N_EDITOR_BASE_URL=https://n8n.example.com -e N8N_WEBHOOK_URL=https://n8n.example.com
  -e N8N_OWNER_EMAIL=owner@example.com -e N8N_OWNER_LAST_NAME=Example -e N8N_OWNER_PASSWORD="$first"
  -e N8N_OWNER_FIRST_NAME=Abcdefghijklmnopqrstuvwxyzabcdefghijklmn)
postgres
port=5678
state() { echo "owners $(sq "select count(*) from \"user\" where \"roleSlug\" = 'global:owner'"), $(sq 'select "firstName", "lastName" from "user"')"; }
good="exit 0, owners 1, Abcdefghijklmnopqrstuvwxyzabcdef|Example"
release a; want "exit $?, $(state), $(said "owner is set up")" "$good, 1" "a new database, a first name of 40 characters"
release a; want "exit $?, $(state), $(said 'already has its owner')" "$good, 1" "a second release"

app web -d > /dev/null; want "$(healthy web /healthz/readiness 60)" healthy "the app"
proxies n8n.example.com /healthz/readiness
sign_in() { visit 50 /rest/login -H 'Content-Type: application/json' -d "{\"emailOrLdapLoginId\":\"owner@example.com\",\"password\":\"$1\"}"; }
want "$(sign_in "$first") $(sign_in wrong)" "200 401" "the owner signs in, another password doesn't"
ask() { # visitor's number, then curl options: 500 when n8n takes the request (it has no mail server), 429 over the limit
  local from=$1; shift
  visit $from /rest/forgot-password -H 'Content-Type: application/json' -d "{\"email\":\"$(made)@example.com\"}" "$@"
}
eighteen() { local i; for i in $(seq 18); do ask $1 > /dev/null; done; }
limit() { # where, two addresses
  want "$(ask $2)" 500 "$1, a first request"
  eighteen $2
  want "$(ask $2)" 500 "$1, the twentieth"
  want "$(ask $2)" 429 "$1, the twenty-first"
  want "$(ask $3)" 500 "$1, another address"
  want "$(ask $2 -H 'X-Forwarded-For: 203.0.113.77')" 429 "$1, the first one that names another address"
  want "$(ask $3 -H "X-Forwarded-For: 203.0.113.$2")" 500 "$1, another address that names the first one"
}
limit "a server" 10 20
at=$direct
limit "a Portainer" 30 40
finish
