#!/bin/sh
# Idempotent Forgejo release command: renders app.ini, runs database migrations, and creates the
# initial administrator account only when no admin exists yet. Never prints the password or passes
# it on a process command line (argv).
#
# Official Forgejo v17.0.2 sources:
# - cmd/admin_user_create.go & cmd/admin_user_change_password.go: neither CLI command accepts a
#   password via stdin, file, or environment variable (`--password` is argv-only).
# - cmd/admin_user_generate_access_token.go: `--raw` writes only a scoped token to stdout.
# - routers/api/v1/admin/user.go: `PATCH /api/v1/admin/users/{username}` sets the user's password
#   from the JSON request body (never argv).
# - routers/api/v1/admin/user_token.go: `GET` and `DELETE /api/v1/admin/users/{username}/tokens`
#   list the temporary tokens and revoke them by name without Basic auth.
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

if [ -x "${DOCKER_SETUP_BIN}" ]; then
  "${DOCKER_SETUP_BIN}"
fi

"${FORGEJO_BIN}" -c "${GITEA_APP_INI}" migrate

# There while the first administrator is made: a release killed before their password was set would
# otherwise leave an account nobody can sign in to. The next release then goes on from here.
mark="$(dirname "${GITEA_APP_INI}")/opscrew-first-admin"
admins="$("${FORGEJO_BIN}" -c "${GITEA_APP_INI}" admin user list --admin)"
if [ ! -f "${mark}" ] && printf '%s\n' "${admins}" | awk 'NR > 1 && NF > 0 { found = 1 } END { exit !found }'; then
  exit 0
fi

if [ -z "${FORGEJO_ADMIN_USERNAME:-}" ] || [ -z "${FORGEJO_ADMIN_EMAIL:-}" ] || [ -z "${FORGEJO_ADMIN_PASSWORD:-}" ]; then
  echo "Forgejo initial admin bootstrap skipped: FORGEJO_ADMIN_USERNAME, FORGEJO_ADMIN_EMAIL and FORGEJO_ADMIN_PASSWORD are required." >&2
  exit 1
fi

umask 077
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
  --scopes write:admin \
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

bootstrap_ini="${workdir}/bootstrap.ini"
cp "${GITEA_APP_INI}" "${bootstrap_ini}"
FORGEJO__server__HTTP_ADDR=127.0.0.1 "${ENV_TO_INI_BIN}" --config "${bootstrap_ini}" >/dev/null

"${FORGEJO_BIN}" -c "${bootstrap_ini}" web \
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

"${CURL_BIN}" -fsS -X PATCH \
  --config "${workdir}/curl.cfg" \
  -H "Content-Type: application/json" \
  --data-binary "@${workdir}/payload.json" \
  "${FORGEJO_BOOTSTRAP_URL}/api/v1/admin/users/${FORGEJO_ADMIN_USERNAME}" >/dev/null
rm -f "${workdir}/payload.json"

# Every token of this script goes, a stopped release's too.
account_url="${FORGEJO_BOOTSTRAP_URL}/api/v1/admin/users/${FORGEJO_ADMIN_USERNAME}"
revoked=1
"${CURL_BIN}" -fsS --config "${workdir}/curl.cfg" "${account_url}/tokens?limit=50" >"${workdir}/tokens.json" || revoked=0
# This release's own token last: it revokes the others.
names="$(grep -o '"name":"opscrew-bootstrap-[0-9]*"' "${workdir}/tokens.json" | cut -d '"' -f 4 | sort -t - -k 3n)"
[ -n "${names}" ] || revoked=0
for name in ${names}; do
  "${CURL_BIN}" -fsS -X DELETE --config "${workdir}/curl.cfg" "${account_url}/tokens/${name}" >/dev/null || revoked=0
done
rm -f "${mark}"
if [ "${revoked}" -ne 1 ]; then
  echo "Forgejo initial admin password was set, but revoking the temporary 'opscrew-bootstrap' access tokens failed. Sign in as ${FORGEJO_ADMIN_USERNAME} and delete them manually in user settings." >&2
  exit 1
fi

echo "Created initial Forgejo admin user: ${FORGEJO_ADMIN_USERNAME}"
