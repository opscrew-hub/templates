#!/bin/sh
# Migrates Open WebUI's database as the login that may change it, before the new version starts.
# Loading `open_webui.config` runs every pending Alembic migration, as the app's own start would.
set -eu
cd /app/backend
export ENABLE_DB_MIGRATIONS=true
python3 -c 'import open_webui.config'
# The table of document vectors, which Open WebUI's migrations leave to its first use.
exec python3 /usr/local/lib/opscrew-pgvector.py release
