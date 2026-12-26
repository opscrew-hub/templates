#!/bin/sh
# Bridges OpsCrew's PostgreSQL and SMTP variables before starting Forgejo's rootless entrypoint.
set -eu

# The release command, with a database login of its own: only the app writes the app's app.ini.
if [ "$#" -gt 0 ]; then exec "$@"; fi

. /usr/local/bin/opscrew-env.sh

exec /usr/local/bin/docker-entrypoint.sh
