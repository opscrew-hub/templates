#!/bin/sh
# Release command: configures MariaDB from env, runs migrations, enables trustProxy, and creates
# the initial admin user once using UPTIME_KUMA_ADMIN_USER and UPTIME_KUMA_ADMIN_PASSWORD without
# ever printing the password.
set -eu
. "${OPSCREW_ENV_SCRIPT:-/usr/local/bin/opscrew-env.sh}"
exec node "${OPSCREW_BOOTSTRAP_SCRIPT:-/usr/local/bin/opscrew-bootstrap.cjs}"
