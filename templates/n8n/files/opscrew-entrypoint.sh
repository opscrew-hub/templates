#!/bin/sh
# Sources OpsCrew's PostgreSQL and SMTP bridge and execs n8n's upstream entrypoint.
set -eu
. /usr/local/bin/opscrew-env.sh
exec /docker-entrypoint.sh "$@"
