#!/bin/sh
# Idempotent Forgejo release command: renders app.ini, runs database migrations, and creates the
# initial administrator account only when no admin exists yet. Never prints the password.
set -eu

# Allow tests to point at stub binaries and a local copy of opscrew-env.sh.
OPSCREW_ENV_SCRIPT="${OPSCREW_ENV_SCRIPT:-/usr/local/bin/opscrew-env.sh}"
DOCKER_SETUP_BIN="${DOCKER_SETUP_BIN:-/usr/local/bin/docker-setup.sh}"
FORGEJO_BIN="${FORGEJO_BIN:-/usr/local/bin/gitea}"
GITEA_APP_INI="${GITEA_APP_INI:-/var/lib/gitea/custom/conf/app.ini}"

. "${OPSCREW_ENV_SCRIPT}"

if [ -x "${DOCKER_SETUP_BIN}" ]; then
  "${DOCKER_SETUP_BIN}"
fi

"${FORGEJO_BIN}" -c "${GITEA_APP_INI}" migrate

admins="$("${FORGEJO_BIN}" -c "${GITEA_APP_INI}" admin user list --admin)"
if printf '%s\n' "${admins}" | awk 'NR > 1 && NF > 0 { found = 1 } END { exit !found }'; then
  exit 0
fi

if [ -z "${FORGEJO_ADMIN_USERNAME:-}" ] || [ -z "${FORGEJO_ADMIN_EMAIL:-}" ] || [ -z "${FORGEJO_ADMIN_PASSWORD:-}" ]; then
  echo "Forgejo initial admin bootstrap skipped: FORGEJO_ADMIN_USERNAME, FORGEJO_ADMIN_EMAIL and FORGEJO_ADMIN_PASSWORD are required." >&2
  exit 1
fi

"${FORGEJO_BIN}" -c "${GITEA_APP_INI}" admin user create \
  --admin \
  --username "${FORGEJO_ADMIN_USERNAME}" \
  --email "${FORGEJO_ADMIN_EMAIL}" \
  --password "${FORGEJO_ADMIN_PASSWORD}" \
  --must-change-password=false >/dev/null

echo "Created initial Forgejo admin user: ${FORGEJO_ADMIN_USERNAME}"
