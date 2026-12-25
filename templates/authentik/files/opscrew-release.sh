#!/bin/sh
# Migrates authentik's database as the login that may change it, before the new version starts.
set -eu
export AUTHENTIK_SKIP_MIGRATIONS=false
exec /usr/local/bin/opscrew-entrypoint.sh migrate
