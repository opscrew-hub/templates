#!/command/with-contenv /usr/bin/bash
# Takes the place of the image's search index step at every start, and first checks that the
# database's schema is this version's. The release command migrates it before a version starts, but
# after a restore from an older version nothing has. One Python process does both, as starting a
# second takes seconds.
cd "${PAPERLESS_SRC_DIR}" || exit 1
exec python3 manage.py shell -c '
import sys
from django.core.management import call_command

try:
    call_command("migrate", "--check", verbosity=0)
except SystemExit:
    sys.exit("OpsCrew: the database is from another version of Paperless-ngx. Deploy the app again: that upgrades the database.")
call_command("document_index", "reindex", "--if-needed", "--no-progress-bar", skip_checks=False)
'
