#!/bin/sh
# OpsCrew entrypoint wrapper for Paperless-ngx: bridges PostgreSQL, Valkey/Redis and SMTP
# variables, then hands PID 1 to s6-overlay's `/init`. It prints no secret.
set -eu

# OpsCrew's one-off commands, such as opscrew-release.sh: by full path on a server, inside `sh -c` in
# a Portainer stack.
case "${1:-}" in
  sh | /*) exec "$@" ;;
esac

. /usr/local/bin/opscrew-env.sh

exec /init "$@"
