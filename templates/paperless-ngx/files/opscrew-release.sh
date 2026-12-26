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
# The table opscrew_install is there while the first install runs, and set only in an empty database.
# Paperless-ngx can't go on from every point where a first install stopped: its check may take what is
# there for an old version. So a release that finds the table starts over, unless there is a user or a
# document: Paperless-ngx makes its first user after its last migration.
python3 manage.py shell -c '
from django.db import connection

with connection.cursor() as cursor:
    tables = connection.introspection.table_names(cursor)

    def used(table):
        cursor.execute(f"SELECT 1 FROM {table} LIMIT 1")
        return cursor.fetchone() is not None

    if not tables:
        cursor.execute("CREATE TABLE opscrew_install (id integer)")
    elif "opscrew_install" in tables and not any(
        table in tables and used(table) for table in ("auth_user", "documents_document")
    ):
        print("An install stopped before its end; starting over.")
        others = [connection.ops.quote_name(table) for table in tables if table != "opscrew_install"]
        if others:
            cursor.execute("DROP TABLE " + ", ".join(others) + " CASCADE")
'
python3 manage.py check
python3 manage.py migrate --skip-checks --no-input
# Paperless-ngx's command also succeeds when it makes no administrator.
exec python3 manage.py shell -c '
import sys
from django.contrib.auth.models import User
from django.core.management import call_command
from django.db import connection

call_command("manage_superuser")
if not User.objects.filter(is_superuser=True).exists():
    sys.exit("OpsCrew: Paperless-ngx has no administrator, as a user who is not one has the name in PAPERLESS_ADMIN_USER. Set another name there, then deploy again.")
with connection.cursor() as cursor:
    cursor.execute("DROP TABLE IF EXISTS opscrew_install")
'
