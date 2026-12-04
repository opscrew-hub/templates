#!/bin/sh
# Sources OpsCrew's MariaDB bridge and execs Uptime Kuma.
set -eu
. /usr/local/bin/opscrew-env.sh
exec "$@"
