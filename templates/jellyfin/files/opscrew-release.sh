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
kept_dir="$(dirname "${data_dir}")"
mark="${kept_dir}/opscrew-install"
help="Jellyfin's own log is in ${log_dir}. Deploy again; if this repeats, open an issue with the last lines of that log."

unreadable() {
  echo "error: Jellyfin can't read all of ${data_dir}, so nothing was changed. Its files must belong to the user jellyfin (1000:1000); give them back to it and deploy again." >&2
  exit 1
}

# Jellyfin reads the visitor's address, which it also tells the home network by, from a request's
# headers only when it comes from a proxy it knows: OpsCrew's are at private addresses, and
# Jellyfin's own port isn't published. A list with entries stays as it is; an empty or missing one is
# filled at every release.
trust_proxies() {
  network_xml="${config_dir}/network.xml"
  proxies="<KnownProxies><string>10.0.0.0/8</string><string>172.16.0.0/12</string><string>192.168.0.0/16</string></KnownProxies>"
  if [ ! -s "${network_xml}" ]; then
    printf '%s\n' '<?xml version="1.0" encoding="utf-8"?>' "<NetworkConfiguration>${proxies}</NetworkConfiguration>" >"${network_xml}.new"
  else
    case "$(tr -d '[:space:]' <"${network_xml}")" in
      *"<KnownProxies/>"* | *"<KnownProxies></KnownProxies>"*)
        sed -zE "s#<KnownProxies *(/>|>[[:space:]]*</KnownProxies>)#${proxies}#" "${network_xml}" >"${network_xml}.new" ;;
      *"<KnownProxies"*) return 0 ;;
      *) sed "s|</NetworkConfiguration>|${proxies}&|" "${network_xml}" >"${network_xml}.new" ;;
    esac
  fi
  if ! grep -q "<KnownProxies" "${network_xml}.new"; then
    rm -f "${network_xml}.new"
    echo "warning: ${network_xml} has no settings to add OpsCrew's proxies to, so Jellyfin sees all visitors as one address. Remove that file and deploy again." >&2
    return 0
  fi
  mv "${network_xml}.new" "${network_xml}"
}

# One release at a time. The lock goes with the process, however it ends.
exec 9>"${mark}.lock"
if ! "${JELLYFIN_FLOCK_BIN:-flock}" -n 9; then
  echo "error: Another release of this app is still running. Wait until it ends, then deploy again." >&2
  exit 1
fi

if [ -e "${system_xml}" ] && [ ! -r "${system_xml}" ]; then unreadable; fi
if [ -f "${system_xml}" ] && grep -q "<IsStartupWizardCompleted>true</IsStartupWizardCompleted>" "${system_xml}"; then
  rm -f "${mark}"
  trust_proxies
  exit 0
fi

admin_user="${JELLYFIN_ADMIN_USER:-admin}"
if [ -z "${JELLYFIN_ADMIN_PASSWORD:-}" ]; then
  echo "error: JELLYFIN_ADMIN_PASSWORD must be set" >&2
  exit 1
fi

if [ -e "${data_dir}" ] && ! find "${data_dir}" >/dev/null 2>&1; then unreadable; fi

# Jellyfin can't go on with a database whose first migrations were cut off, so the install starts over.
# What the stopped one left is moved aside, never removed.
if [ -f "${mark}" ] && [ -d "${data_dir}" ]; then
  stopped="${data_dir}.stopped-$(date +%s)"
  mv "${data_dir}" "${stopped}"
  echo "An install stopped before its end; starting over. Its files are in ${stopped}."
elif [ -z "$(find "${data_dir}" -type f 2>/dev/null | head -n 1)" ]; then
  : >"${mark}"
fi

mkdir -p "${data_dir}" "${config_dir}" "${log_dir}" "${cache_dir}" "${media_dir}"
trust_proxies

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
    ) >/dev/null 2>&1 9>&- &
    limit_pid=$!
    wait "${jf_pid}" 2>/dev/null || true
    kill "${limit_pid}" 2>/dev/null || true
    jf_pid=""
  fi
}
trap cleanup EXIT
trap 'exit 1' INT TERM

"${jellyfin_bin}" --nowebclient >/dev/null 2>&1 9>&- &
jf_pid=$!

# A small server can take minutes for the first migrations.
ready=0
wait_seconds="${JELLYFIN_BOOTSTRAP_WAIT_SECONDS:-300}"
deadline=$(($(date +%s) + wait_seconds))
while [ "$(date +%s)" -lt "${deadline}" ]; do
  if ! kill -0 "${jf_pid}" 2>/dev/null; then
    echo "error: Jellyfin exited before its first-run setup was ready. ${help}" >&2
    exit 1
  fi
  # The setup's own first call: /health answers 200 while Jellyfin still starts.
  if curl --noproxy 'localhost,127.0.0.1' --max-time 5 -fsS -o /dev/null "${base_url}/Startup/FirstUser" 2>/dev/null; then
    ready=1
    break
  fi
  sleep 1
done

if [ "${ready}" -ne 1 ]; then
  echo "error: Jellyfin was not ready for its first-run setup within ${wait_seconds}s. ${help}" >&2
  exit 1
fi

post_seconds="${JELLYFIN_BOOTSTRAP_POST_SECONDS:-30}"
name_json=$(json_escape "${admin_user}")
pass_json=$(json_escape "${JELLYFIN_ADMIN_PASSWORD}")

setup_failed() {
  echo "error: Jellyfin did not finish its first-run setup. ${help}" >&2
  exit 1
}
printf '{"Name":"%s","%s":"%s"}' "${name_json}" "Password" "${pass_json}" \
  | curl --noproxy 'localhost,127.0.0.1' --max-time "${post_seconds}" -fsS -o /dev/null -X POST -H "Content-Type: application/json" --data-binary @- "${base_url}/Startup/User" || setup_failed
curl --noproxy 'localhost,127.0.0.1' --max-time "${post_seconds}" -fsS -o /dev/null -X POST "${base_url}/Startup/Complete" || setup_failed

cleanup

if [ ! -f "${system_xml}" ] || ! grep -q "<IsStartupWizardCompleted>true</IsStartupWizardCompleted>" "${system_xml}"; then
  setup_failed
fi
rm -f "${mark}"

echo "Completed initial Jellyfin setup for admin user: ${admin_user}"
