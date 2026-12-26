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
# document. The first user is django-guardian's AnonymousUser, made after the last migration, so a site
# with an owner always has one. Tables of anything else stop the release, and without CASCADE so does
# whatever else depends on Paperless-ngx's.
python3 manage.py shell -c '
import sys
from django.apps import apps
from django.db import DatabaseError, connection, transaction

MARK = "opscrew_install"

def own(table):
    models = apps.get_models(include_auto_created=True, include_swapped=True)
    names = {MARK, "django_migrations", "auditlog_logentry", *(model._meta.db_table for model in models)}
    # Its migrations also make tables that a later one renames or removes.
    return table in names or table.startswith(("documents_", "paperless_", "django_celery_results_"))

def start_over(cursor):
    cursor.execute("SET LOCAL lock_timeout = 30000")
    tables = connection.introspection.table_names(cursor)
    for table in ("auth_user", "documents_document"):
        if table in tables:
            cursor.execute(f"LOCK TABLE {table} IN ACCESS EXCLUSIVE MODE")
            cursor.execute(f"SELECT 1 FROM {table} LIMIT 1")
            if cursor.fetchone():
                return
    tables = connection.introspection.table_names(cursor)
    others = [table for table in tables if not own(table)]
    if others:
        names = ", ".join(others[:5])
        sys.exit(f"OpsCrew: An install stopped before its end, but the database also holds tables that are not from Paperless-ngx ({names}), so nothing was changed. Move them to a database of their own, then deploy again.")
    print("An install stopped before its end; starting over.")
    tables = [connection.ops.quote_name(table) for table in tables if table != MARK]
    if tables:
        cursor.execute("DROP TABLE " + ", ".join(tables))

try:
    with transaction.atomic(), connection.cursor() as cursor:
        tables = connection.introspection.table_names(cursor)
        if not tables:
            cursor.execute(f"CREATE TABLE {MARK} (id integer)")
        elif MARK in tables:
            start_over(cursor)
except DatabaseError as error:
    reason = str(error).split("\n")[0]
    sys.exit(f"OpsCrew: The database could not be prepared, so nothing was changed: {reason}")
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
