#!/bin/sh
# Prepares the database before the new version starts, as the login that may change its schema:
# Paperless-ngx's own checks (one of them refuses a skipped version), its migrations and its first
# administrator. The image does the same at every start, which takes long on a small server, so the
# starter Dockerfile turns those steps off. OpsCrew runs this before the broker starts, so it must
# not need Valkey.
set -eu
: "${PAPERLESS_ADMIN_PASSWORD:?is empty. Set it, then deploy again.}"
. /usr/local/bin/opscrew-env.sh
cd "${PAPERLESS_SRC_DIR:-/usr/src/paperless/src}"
python3 manage.py check
python3 manage.py migrate --skip-checks --no-input
# Paperless-ngx's command also succeeds when it makes no administrator.
exec python3 manage.py shell -c '
import sys
from django.contrib.auth.models import User
from django.core.management import call_command

call_command("manage_superuser")
if not User.objects.filter(is_superuser=True).exists():
    sys.exit("OpsCrew: Paperless-ngx has no administrator, as a user who is not one has the name in PAPERLESS_ADMIN_USER. Set another name there, then deploy again.")
'
