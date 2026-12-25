#!/bin/sh
# OpsCrew entrypoint wrapper for Paperless-ngx: bridges PostgreSQL, Valkey/Redis and SMTP
# variables, then hands PID 1 to s6-overlay's `/init`, or migrates the database when called with
# `release`. It prints no secret.
set -eu

. /usr/local/bin/opscrew-env.sh

if [ "${1:-}" = release ]; then
  # The image's own migration step (init-migrations). OpsCrew runs it before the broker starts, so
  # it must not need Valkey.
  cd /usr/src/paperless/src
  exec python3 manage.py migrate --skip-checks --no-input
fi

exec /init "$@"
