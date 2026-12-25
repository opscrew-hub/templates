#!/bin/sh
# Migrates Open WebUI's database as the login that may change it, before the new version starts.
# Loading `open_webui.config` runs every pending Alembic migration, as the app's own start would.
set -eu
cd /app/backend
export ENABLE_DB_MIGRATIONS=true
exec python3 -c 'import open_webui.config'
