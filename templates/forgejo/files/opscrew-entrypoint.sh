#!/bin/sh
# Bridges OpsCrew's PostgreSQL and SMTP variables before starting Forgejo's rootless entrypoint.
set -eu

. /usr/local/bin/opscrew-env.sh

exec /usr/local/bin/docker-entrypoint.sh "$@"
