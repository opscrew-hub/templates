#!/bin/sh
# Migrates Paperless-ngx's database as the login that may change it, before the new version starts:
# the image's own steps (init-migrations), its check for a skipped version first. OpsCrew runs this
# before the broker starts, so it must not need Valkey.
set -eu
. /usr/local/bin/opscrew-env.sh
cd /usr/src/paperless/src
python3 manage.py check --tag compatibility paperless
exec python3 manage.py migrate --skip-checks --no-input
