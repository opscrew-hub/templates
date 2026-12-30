#!/bin/sh
# Idempotent Gitea release command: runs database migrations, and creates the initial administrator
# account when no admin exists yet. Never prints the password or passes it on a process command
# line (argv).
#
# Official Gitea v29.0.0 sources:
# - cmd/migrate.go: `gitea migrate` initializes and migrates the database schema.
# - cmd/admin_user_list.go: `gitea admin user list --admin` lists administrator accounts, and
#   without `--admin` every account (ID, Username, Email, ...).
# - cmd/admin_user_create.go & cmd/helper.go: `gitea admin user create --password-file -` reads
#   the user password from stdin (`cliReadSecret`) so it never appears in process argv.
set -eu

# Allow tests to point at stub binaries and a local copy of opscrew-env.sh.
OPSCREW_ENV_SCRIPT="${OPSCREW_ENV_SCRIPT:-/usr/local/bin/opscrew-env.sh}"
DOCKER_SETUP_BIN="${DOCKER_SETUP_BIN:-/usr/local/bin/docker-setup.sh}"
GITEA_BIN="${GITEA_BIN:-/usr/local/bin/gitea}"
GITEA_APP_INI="${GITEA_APP_INI:-/var/lib/gitea/custom/conf/app.ini}"

. "${OPSCREW_ENV_SCRIPT}"

# The image names a temporary folder that only its setup makes.
mkdir -p "${TMPDIR:-/tmp}"
workdir="$(mktemp -d)"

cleanup() {
  status=$?
  trap - EXIT INT TERM
  rm -rf "${workdir}"
  exit "${status}"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

# The release works on its own copy of app.ini: Gitea's setup writes this command's settings into
# the file it is given. The app writes its own when it starts, the secrets Gitea generates included.
kept_dir="$(dirname "${GITEA_APP_INI}")"
mkdir -p "${kept_dir}"
if [ -f "${GITEA_APP_INI}" ]; then cp "${GITEA_APP_INI}" "${workdir}/app.ini"; fi
export GITEA_APP_INI="${workdir}/app.ini"

if [ -x "${DOCKER_SETUP_BIN}" ]; then
  "${DOCKER_SETUP_BIN}"
fi

"${GITEA_BIN}" -c "${GITEA_APP_INI}" migrate

admins="$("${GITEA_BIN}" -c "${GITEA_APP_INI}" admin user list --admin)"
if printf '%s\n' "${admins}" | awk 'NR > 1 && NF > 0 { found = 1 } END { exit !found }'; then
  exit 0
fi

if [ -z "${GITEA_ADMIN_USERNAME:-}" ] || [ -z "${GITEA_ADMIN_EMAIL:-}" ] || [ -z "${GITEA_ADMIN_PASSWORD:-}" ]; then
  echo "Gitea initial admin bootstrap skipped: GITEA_ADMIN_USERNAME, GITEA_ADMIN_EMAIL and GITEA_ADMIN_PASSWORD are required." >&2
  exit 1
fi

# An account that isn't an administrator can have that name or email, when the site's administrators
# were removed. Gitea makes no second one, and this release never makes that person an administrator.
# The site worked without one until now, so the new version still goes live.
users="$("${GITEA_BIN}" -c "${GITEA_APP_INI}" admin user list)"
if printf '%s\n' "${users}" | name="${GITEA_ADMIN_USERNAME}" email="${GITEA_ADMIN_EMAIL}" awk '
  NR > 1 && (tolower($2) == tolower(ENVIRON["name"]) || tolower($3) == tolower(ENVIRON["email"])) { found = 1 }
  END { exit !found }'; then
  echo "No administrator was made: this site has none, and an account that isn't one already has the name or email of GITEA_ADMIN_USERNAME and GITEA_ADMIN_EMAIL. Set both to ones no account has and deploy again." >&2
  exit 0
fi

# Pass the password on stdin via `--password-file -` so it never appears in process argv.
printf '%s\n' "${GITEA_ADMIN_PASSWORD}" | "${GITEA_BIN}" -c "${GITEA_APP_INI}" admin user create \
  --admin \
  --username "${GITEA_ADMIN_USERNAME}" \
  --email "${GITEA_ADMIN_EMAIL}" \
  --password-file - \
  --must-change-password=false >/dev/null

echo "Created initial Gitea admin user: ${GITEA_ADMIN_USERNAME}"
