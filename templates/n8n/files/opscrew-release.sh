#!/bin/sh
# n8n's release step: see opscrew-bootstrap.mjs.
set -eu
. /usr/local/bin/opscrew-env.sh
exec node /usr/local/bin/opscrew-bootstrap.mjs
