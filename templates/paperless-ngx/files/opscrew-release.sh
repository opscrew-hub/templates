#!/bin/sh
# Prepares the database before the new version starts, as the login that may change its schema:
# Paperless-ngx's own checks (one of them refuses a skipped version), its migrations and its first
# administrator. The image does the same at every start, which takes long on a small server, so the
# starter Dockerfile turns those steps off. OpsCrew runs this before the broker starts, so it must
# not need Valkey.
set -eu
. /usr/local/bin/opscrew-env.sh
cd /usr/src/paperless/src
python3 manage.py check
python3 manage.py migrate --skip-checks --no-input
exec python3 manage.py manage_superuser --skip-checks
