#!/bin/sh
# Idempotent first-deploy setup for Jellyfin.
# Completes the startup wizard once against localhost using JELLYFIN_ADMIN_USER and
# JELLYFIN_ADMIN_PASSWORD so no public first-run setup page stays open. Never prints the password
# and never passes it in command-line arguments.
set -eu

data_dir="${JELLYFIN_DATA_DIR:-/srv/jellyfin/data/config}"
config_dir="${JELLYFIN_CONFIG_DIR:-/srv/jellyfin/data/config/config}"
log_dir="${JELLYFIN_LOG_DIR:-/srv/jellyfin/data/config/log}"
cache_dir="${JELLYFIN_CACHE_DIR:-/srv/jellyfin/data/cache}"
media_dir="${JELLYFIN_MEDIA_DIR:-/srv/jellyfin/data/media}"
system_xml="${config_dir}/system.xml"
# There while the first install runs, and set only in an empty data folder.
mark="$(dirname "${data_dir}")/opscrew-install"

if [ -f "${system_xml}" ] && grep -q "<IsStartupWizardCompleted>true</IsStartupWizardCompleted>" "${system_xml}"; then
  rm -f "${mark}"
  exit 0
fi

admin_user="${JELLYFIN_ADMIN_USER:-admin}"
if [ -z "${JELLYFIN_ADMIN_PASSWORD:-}" ]; then
  echo "error: JELLYFIN_ADMIN_PASSWORD must be set" >&2
  exit 1
fi

# Jellyfin can't go on with a database whose first migrations were cut off, so the install starts over.
# What the stopped one left is moved aside, never removed.
if [ -f "${mark}" ] && [ -d "${data_dir}" ]; then
  stopped="${data_dir}.stopped-$(date +%s)"
  mv "${data_dir}" "${stopped}"
  echo "An install stopped before its end; starting over. Its files are in ${stopped}."
elif [ -z "$(find "${data_dir}" -type f 2>/dev/null | head -n 1)" ]; then
  mkdir -p "$(dirname "${mark}")"
  : >"${mark}"
fi

mkdir -p "${data_dir}" "${config_dir}" "${log_dir}" "${cache_dir}" "${media_dir}"

# Pure POSIX sh JSON string escaper (zero subprocesses so secrets never appear in argv).
json_escape() {
  val=$1
  out=""
  while [ -n "${val}" ]; do
    rest=${val#?}
    ch=${val%"${rest}"}
    case "${ch}" in
      '\') out="${out}\\\\" ;;
      '"') out="${out}\\\"" ;;
      *)   out="${out}${ch}" ;;
    esac
    val=${rest}
  done
  printf '%s' "${out}"
}

base_url="${JELLYFIN_BOOTSTRAP_URL:-http://127.0.0.1:8096}"
jellyfin_bin="${JELLYFIN_BIN:-/jellyfin/jellyfin}"

# Jellyfin loses a request to stop while it still starts, so it gets a time limit.
jf_pid=""
cleanup() {
  if [ -n "${jf_pid}" ]; then
    kill -TERM "${jf_pid}" 2>/dev/null || true
    (
      sleep "${JELLYFIN_BOOTSTRAP_STOP_SECONDS:-30}"
      kill -KILL "${jf_pid}"
    ) >/dev/null 2>&1 &
    limit_pid=$!
    wait "${jf_pid}" 2>/dev/null || true
    kill "${limit_pid}" 2>/dev/null || true
    jf_pid=""
  fi
}
trap cleanup EXIT
trap 'exit 1' INT TERM

"${jellyfin_bin}" --nowebclient >/dev/null 2>&1 &
jf_pid=$!

ready=0
attempt=0
max_attempts="${JELLYFIN_BOOTSTRAP_WAIT_SECONDS:-60}"
while [ "${attempt}" -lt "${max_attempts}" ]; do
  if ! kill -0 "${jf_pid}" 2>/dev/null; then
    echo "error: Jellyfin exited before its first-run setup was ready" >&2
    exit 1
  fi
  # The setup's own first call: /health answers 200 while Jellyfin still starts.
  if curl --noproxy 'localhost,127.0.0.1' -fsS -o /dev/null "${base_url}/Startup/FirstUser" 2>/dev/null; then
    ready=1
    break
  fi
  attempt=$((attempt + 1))
  sleep 1
done

if [ "${ready}" -ne 1 ]; then
  echo "error: Jellyfin was not ready for its first-run setup within ${max_attempts}s" >&2
  exit 1
fi

name_json=$(json_escape "${admin_user}")
pass_json=$(json_escape "${JELLYFIN_ADMIN_PASSWORD}")

printf '{"Name":"%s","%s":"%s"}' "${name_json}" "Password" "${pass_json}" \
  | curl --noproxy 'localhost,127.0.0.1' -fsS -o /dev/null -X POST -H "Content-Type: application/json" --data-binary @- "${base_url}/Startup/User"
curl --noproxy 'localhost,127.0.0.1' -fsS -o /dev/null -X POST "${base_url}/Startup/Complete"

cleanup

if [ ! -f "${system_xml}" ] || ! grep -q "<IsStartupWizardCompleted>true</IsStartupWizardCompleted>" "${system_xml}"; then
  echo "error: Jellyfin did not persist IsStartupWizardCompleted=true in system.xml" >&2
  exit 1
fi
rm -f "${mark}"

echo "Completed initial Jellyfin setup for admin user: ${admin_user}"
