#!/bin/sh
# Sources OpsCrew's PostgreSQL and SMTP bridge and execs n8n's upstream entrypoint, which hands every
# argument to `n8n`. So a command of its own, the release step's path on a server or `sh -c …` in a
# Portainer stack, runs as it is.
set -eu
. /usr/local/bin/opscrew-env.sh
case "${1:-}" in
  sh | /*) exec "$@" ;;
esac
exec /docker-entrypoint.sh "$@"
