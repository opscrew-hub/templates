#!/bin/bash
# n8n reads the visitor's address behind OpsCrew's proxies: its limit on password resets, 20 in five
# minutes, counts each address alone.
kept=/home/node/.n8n
command=
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
key=$(made)
settings=(-e N8N_ENCRYPTION_KEY="$key" -e N8N_HOST=n8n.example.com)
port=5678
app web -d > /dev/null; want "$(healthy web /healthz/readiness 60)" healthy "a new folder"
proxies n8n.example.com /healthz/readiness
ask() { # visitor's number, then curl options: whether n8n still takes a request
  local from=$1 code; shift
  code=$(visit $from /rest/forgot-password -H 'Content-Type: application/json' -d "{\"email\":\"$(made)@example.com\"}" "$@")
  case $code in 429) echo refused ;; 000 | 404 | 502 | 503) echo "no answer: $code" ;; *) echo taken ;; esac
}
used_up() { local i; for i in $(seq 20); do ask "$@" > /dev/null; done; ask "$@"; }
want "$(ask 10)" taken "a first request"
want "$(used_up 10)" refused "after twenty"
want "$(ask 20)" taken "another address"
want "$(ask 10 -H 'X-Forwarded-For: 203.0.113.77')" refused "the first one that names another address"
want "$(ask 20 -H 'X-Forwarded-For: 203.0.113.10')" taken "another address that names the first one"
at=$direct
want "$(ask 30)" taken "on a Portainer, a first request"
want "$(used_up 30)" refused "on a Portainer, after twenty"
want "$(ask 40)" taken "on a Portainer, another address"
want "$(ask 30 -H 'X-Forwarded-For: 203.0.113.77')" refused "on a Portainer, the first one that names another address"
finish
