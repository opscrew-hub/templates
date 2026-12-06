#!/bin/sh
# Idempotent first-deploy setup for n8n.
# Runs PostgreSQL migrations and claims initial instance ownership once against localhost so no
# public `/setup` page stays open. Never prints or passes the owner password in argv.
set -eu
. /usr/local/bin/opscrew-env.sh
exec node /usr/local/bin/opscrew-bootstrap.mjs
