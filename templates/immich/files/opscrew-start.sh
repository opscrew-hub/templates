#!/bin/sh
# Starts Immich with its public setup routes closed, once it has its administrator.
set -eu
node /usr/local/lib/opscrew-first-admin.mjs
unset IMMICH_ADMIN_EMAIL IMMICH_ADMIN_PASSWORD
export IMMICH_ALLOW_SETUP=false
exec start.sh
