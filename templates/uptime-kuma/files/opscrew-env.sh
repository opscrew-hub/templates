#!/bin/sh
# Shared environment bridge sourced by Uptime Kuma's OpsCrew entrypoint and release command.
# Maps OpsCrew's MariaDB variables into Uptime Kuma's `UPTIME_KUMA_DB_*` variables without echoing
# any secret.

export UPTIME_KUMA_PORT=3001
export DATA_DIR="${DATA_DIR:-/app/data/}"

# Bridge OpsCrew's MariaDB variables (discrete DB_* take precedence over DATABASE_URL).
if [ -n "${DB_HOST:-}" ]; then
  export UPTIME_KUMA_DB_TYPE=mariadb
  export UPTIME_KUMA_DB_HOSTNAME="${DB_HOST}"
  export UPTIME_KUMA_DB_PORT="${DB_PORT:-3306}"
  export UPTIME_KUMA_DB_NAME="${DB_NAME:-kuma}"
  export UPTIME_KUMA_DB_USERNAME="${DB_USER:-kuma}"
  if [ -n "${DB_PASSWORD:-}" ]; then
    export UPTIME_KUMA_DB_PASSWORD="${DB_PASSWORD}"
  fi
elif [ -n "${DATABASE_URL:-}" ]; then
  rest="${DATABASE_URL#*://}"
  creds="${rest%%@*}"
  hostpath="${rest#*@}"
  hostport="${hostpath%%/*}"
  dbwithquery="${hostpath#*/}"
  dbname="${dbwithquery%%\?*}"
  dbuser="${creds%%:*}"
  dbpass="${creds#*:}"
  case "${hostport}" in
    *:*)
      dbhost="${hostport%%:*}"
      dbport="${hostport#*:}"
      ;;
    *)
      dbhost="${hostport}"
      dbport=3306
      ;;
  esac
  export UPTIME_KUMA_DB_TYPE=mariadb
  export UPTIME_KUMA_DB_HOSTNAME="${dbhost}"
  export UPTIME_KUMA_DB_PORT="${dbport}"
  export UPTIME_KUMA_DB_NAME="${dbname}"
  export UPTIME_KUMA_DB_USERNAME="${dbuser}"
  export UPTIME_KUMA_DB_PASSWORD="${dbpass}"
fi
