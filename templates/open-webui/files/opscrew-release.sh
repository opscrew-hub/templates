#!/bin/sh
# Migrates Open WebUI's database as the login that may change it, before the new version starts.
# Loading `open_webui.config` runs every pending Alembic migration, as the app's own start would.
set -eu
cd /app/backend
export ENABLE_DB_MIGRATIONS=true
# As the Dockerfile sets it for the app; without it, Open WebUI prints a warning.
export CORS_ALLOW_ORIGIN="${CORS_ALLOW_ORIGIN:-$(printf %s "$WEBUI_URL" | cut -d/ -f1-3)}"
python3 -c 'import open_webui.config'
# The table of document vectors, which Open WebUI's migrations leave to its first use. Python looks
# for `open_webui` beside a script it runs, not in this folder.
export PYTHONPATH=/app/backend
python3 /usr/local/lib/opscrew-pgvector.py release
# The administrator, before the site opens.
exec python3 /usr/local/lib/opscrew-admin.py release
