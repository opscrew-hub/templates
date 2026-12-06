#!/bin/sh
# OpsCrew entrypoint wrapper for Paperless-ngx: bridges PostgreSQL, Valkey/Redis and SMTP
# variables, then hands PID 1 to s6-overlay's `/init` without printing any secret.
set -eu

. /usr/local/bin/opscrew-env.sh

exec /init "$@"
