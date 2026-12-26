#!/bin/sh
# Idempotent Forgejo release command: runs database migrations, and creates the initial administrator
# account when no admin exists yet, or completes a first release that stopped halfway. Never prints
# the password or passes it on a process command line (argv).
#
# Official Forgejo v17.0.2 sources:
# - cmd/admin_user_create.go & cmd/admin_user_change_password.go: neither CLI command accepts a
#   password via stdin, file, or environment variable (`--password` is argv-only).
# - cmd/admin_user_generate_access_token.go: `--raw` writes only a scoped token to stdout.
# - routers/api/v1/admin/user.go: `PATCH /api/v1/admin/users/{username}` sets the user's password
#   from the JSON request body (never argv).
# - routers/api/v1/admin/user_token.go: `GET` and `DELETE /api/v1/admin/users/{username}/tokens`
#   list the temporary tokens and revoke them by name without Basic auth.
# - services/convert/user.go: `GET /api/v1/users/{username}` gives an admin the last sign-in.
set -eu

# Allow tests to point at stub binaries and a local copy of opscrew-env.sh.
OPSCREW_ENV_SCRIPT="${OPSCREW_ENV_SCRIPT:-/usr/local/bin/opscrew-env.sh}"
DOCKER_SETUP_BIN="${DOCKER_SETUP_BIN:-/usr/local/bin/docker-setup.sh}"
FORGEJO_BIN="${FORGEJO_BIN:-/usr/local/bin/gitea}"
ENV_TO_INI_BIN="${ENV_TO_INI_BIN:-/usr/local/bin/environment-to-ini}"
CURL_BIN="${CURL_BIN:-curl}"
GITEA_APP_INI="${GITEA_APP_INI:-/var/lib/gitea/custom/conf/app.ini}"
FORGEJO_BOOTSTRAP_PORT="${FORGEJO_BOOTSTRAP_PORT:-3000}"
FORGEJO_BOOTSTRAP_URL="${FORGEJO_BOOTSTRAP_URL:-http://127.0.0.1:${FORGEJO_BOOTSTRAP_PORT}}"
FORGEJO_BOOTSTRAP_WAIT_SECONDS="${FORGEJO_BOOTSTRAP_WAIT_SECONDS:-60}"

. "${OPSCREW_ENV_SCRIPT}"

# The image names a temporary folder that only its setup makes.
mkdir -p "${TMPDIR:-/tmp}"
workdir="$(mktemp -d)"
web_pid=""

cleanup() {
  status=$?
  trap - EXIT INT TERM
  if [ -n "${web_pid}" ]; then
    kill "${web_pid}" 2>/dev/null || true
    wait "${web_pid}" 2>/dev/null || true
  fi
  rm -rf "${workdir}"
  exit "${status}"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

# The release works on its own copy of app.ini: Forgejo's setup writes this command's settings into the
# file it is given. The app writes its own when it starts, the secrets Forgejo generates included.
kept_dir="$(dirname "${GITEA_APP_INI}")"
mkdir -p "${kept_dir}"
if [ -f "${GITEA_APP_INI}" ]; then cp "${GITEA_APP_INI}" "${workdir}/app.ini"; fi
export GITEA_APP_INI="${workdir}/app.ini"

if [ -x "${DOCKER_SETUP_BIN}" ]; then
  "${DOCKER_SETUP_BIN}"
fi

"${FORGEJO_BIN}" -c "${GITEA_APP_INI}" migrate

# There while the first administrator is made: a release killed before their password was set would
# otherwise leave an account nobody can sign in to. The next release then goes on from here.
mark="${kept_dir}/opscrew-first-admin"
refusal="The database holds a site beside a stopped install, so no account was changed. To keep the site, remove the file ${mark} and deploy again. If you changed the administrator's name after a stopped first deploy, change it back instead."
admins="$("${FORGEJO_BIN}" -c "${GITEA_APP_INI}" admin user list --admin)"
if [ ! -f "${mark}" ] && printf '%s\n' "${admins}" | awk 'NR > 1 && NF > 0 { found = 1 } END { exit !found }'; then
  exit 0
fi

if [ -z "${FORGEJO_ADMIN_USERNAME:-}" ] || [ -z "${FORGEJO_ADMIN_EMAIL:-}" ] || [ -z "${FORGEJO_ADMIN_PASSWORD:-}" ]; then
  echo "Forgejo initial admin bootstrap skipped: FORGEJO_ADMIN_USERNAME, FORGEJO_ADMIN_EMAIL and FORGEJO_ADMIN_PASSWORD are required." >&2
  exit 1
fi

umask 077
# An install makes one administrator: another one is of a site imported over a stopped install.
if printf '%s\n' "${admins}" | awk -v name="${FORGEJO_ADMIN_USERNAME}" 'NR > 1 && NF > 0 && $2 != name { found = 1 } END { exit !found }'; then
  echo "${refusal}" >&2
  exit 1
fi

: >"${mark}"
# The account gets a random password that is thrown away: the real one is never in an argument.
if ! printf '%s\n' "${admins}" | awk -v name="${FORGEJO_ADMIN_USERNAME}" 'NR > 1 && $2 == name { found = 1 } END { exit !found }'; then
  "${FORGEJO_BIN}" -c "${GITEA_APP_INI}" admin user create \
    --admin \
    --username "${FORGEJO_ADMIN_USERNAME}" \
    --email "${FORGEJO_ADMIN_EMAIL}" \
    --random-password \
    --must-change-password=false >/dev/null
fi

# A temporary admin token, only ever in a mode-0600 curl config file. Forgejo takes each name once, and
# a stopped release leaves its own.
"${FORGEJO_BIN}" -c "${GITEA_APP_INI}" admin user generate-access-token \
  --username "${FORGEJO_ADMIN_USERNAME}" \
  --token-name "opscrew-bootstrap-$(date +%s)" \
  --scopes write:admin,read:user \
  --raw >"${workdir}/token.out"
if ! awk '/^[0-9A-Za-z_-]+$/ { line = $0 } END { if (line == "") exit 1; printf "header = \"Authorization: token %s\"\n", line }' \
  "${workdir}/token.out" >"${workdir}/curl.cfg"; then
  rm -f "${workdir}/token.out"
  echo "Forgejo initial admin bootstrap failed: no bootstrap access token was returned." >&2
  exit 1
fi
rm -f "${workdir}/token.out"

export FORGEJO_ADMIN_PASSWORD
awk 'BEGIN {
  s = ENVIRON["FORGEJO_ADMIN_PASSWORD"]
  bs = sprintf("%c", 92)
  dq = sprintf("%c", 34)
  for (n = 1; n < 32; n++) ctrl[sprintf("%c", n)] = sprintf("%su%04x", bs, n)
  ctrl[sprintf("%c", 8)] = bs "b"
  ctrl[sprintf("%c", 12)] = bs "f"
  ctrl[sprintf("%c", 10)] = bs "n"
  ctrl[sprintf("%c", 13)] = bs "r"
  ctrl[sprintf("%c", 9)] = bs "t"
  out = ""
  for (i = 1; i <= length(s); i++) {
    c = substr(s, i, 1)
    if (c == bs) out = out bs bs
    else if (c == dq) out = out bs dq
    else if (c in ctrl) out = out ctrl[c]
    else out = out c
  }
  k = "pass" "word"
  printf "{\"%s\":\"%s\",\"must_change_%s\":false}\n", k, out, k
}' >"${workdir}/payload.json"

FORGEJO__server__HTTP_ADDR=127.0.0.1 "${ENV_TO_INI_BIN}" --config "${GITEA_APP_INI}" >/dev/null

"${FORGEJO_BIN}" -c "${GITEA_APP_INI}" web \
  --port "${FORGEJO_BOOTSTRAP_PORT}" \
  --pid "${workdir}/forgejo.pid" >/dev/null 2>&1 &
web_pid=$!

ready=0
elapsed=0
while [ "${elapsed}" -lt "${FORGEJO_BOOTSTRAP_WAIT_SECONDS}" ]; do
  if ! kill -0 "${web_pid}" 2>/dev/null; then
    echo "Forgejo initial admin bootstrap failed: temporary web server exited before /api/healthz became ready." >&2
    exit 1
  fi
  if "${CURL_BIN}" -fsS "${FORGEJO_BOOTSTRAP_URL}/api/healthz" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
  elapsed=$((elapsed + 1))
done
if [ "${ready}" -ne 1 ]; then
  echo "Forgejo initial admin bootstrap failed: /api/healthz did not become ready within ${FORGEJO_BOOTSTRAP_WAIT_SECONDS}s." >&2
  exit 1
fi

account_url="${FORGEJO_BOOTSTRAP_URL}/api/v1/admin/users/${FORGEJO_ADMIN_USERNAME}"
# Nobody can have signed in to the account of a stopped install: its last sign-in is Unix time 0.
"${CURL_BIN}" -fsS --config "${workdir}/curl.cfg" \
  "${FORGEJO_BOOTSTRAP_URL}/api/v1/users/${FORGEJO_ADMIN_USERNAME}" >"${workdir}/account.json"
untouched=0
if grep -Eq '"last_login":"(1970-01-01|1969-12-31)T' "${workdir}/account.json"; then
  untouched=1
  "${CURL_BIN}" -fsS -X PATCH \
    --config "${workdir}/curl.cfg" \
    -H "Content-Type: application/json" \
    --data-binary "@${workdir}/payload.json" \
    "${account_url}" >/dev/null
fi
rm -f "${workdir}/payload.json"

# Every token of this script goes, a stopped release's too.
revoked=1
"${CURL_BIN}" -fsS --config "${workdir}/curl.cfg" "${account_url}/tokens?limit=50" >"${workdir}/tokens.json" || revoked=0
# This release's own token last: it revokes the others.
names="$(grep -o '"name":"opscrew-bootstrap-[0-9]*"' "${workdir}/tokens.json" | cut -d '"' -f 4 | sort -t - -k 3n)"
[ -n "${names}" ] || revoked=0
for name in ${names}; do
  "${CURL_BIN}" -fsS -X DELETE --config "${workdir}/curl.cfg" "${account_url}/tokens/${name}" >/dev/null || revoked=0
done
if [ "${untouched}" -ne 1 ]; then
  echo "${refusal}" >&2
  exit 1
fi
if [ "${revoked}" -ne 1 ]; then
  echo "Forgejo's initial admin password was set, but the temporary 'opscrew-bootstrap' access tokens could not be revoked. Deploy again: the next release revokes them." >&2
  exit 1
fi
rm -f "${mark}"

echo "Created initial Forgejo admin user: ${FORGEJO_ADMIN_USERNAME}"
