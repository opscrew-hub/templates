#!/bin/sh
# Bridges OpsCrew's PostgreSQL and optional SMTP variables into authentik's `AUTHENTIK_*`
# environment variables and execs `ak` (`server` or `worker`) without echoing any secret.
set -eu

export AUTHENTIK_STORAGE__FILE__PATH=/data

# Bridge OpsCrew's PostgreSQL variables (discrete DB_* take precedence over DATABASE_URL).
if [ -n "${DB_HOST:-}" ]; then
  export AUTHENTIK_POSTGRESQL__HOST="${DB_HOST}"
  export AUTHENTIK_POSTGRESQL__PORT="${DB_PORT:-5432}"
  export AUTHENTIK_POSTGRESQL__NAME="${DB_NAME:-authentik}"
  export AUTHENTIK_POSTGRESQL__USER="${DB_USER:-authentik}"
  if [ -n "${DB_PASSWORD:-}" ]; then
    export AUTHENTIK_POSTGRESQL__PASSWORD="${DB_PASSWORD}"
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
      dbport=5432
      ;;
  esac
  export AUTHENTIK_POSTGRESQL__HOST="${dbhost}"
  export AUTHENTIK_POSTGRESQL__PORT="${dbport}"
  export AUTHENTIK_POSTGRESQL__NAME="${dbname}"
  export AUTHENTIK_POSTGRESQL__USER="${dbuser}"
  export AUTHENTIK_POSTGRESQL__PASSWORD="${dbpass}"
fi

# Bridge optional SMTP TLS mode into authentik's mutually exclusive TLS/SSL flags.
if [ -n "${AUTHENTIK_EMAIL__HOST:-}" ]; then
  case "${SMTP_TLS:-starttls}" in
    implicit)
      export AUTHENTIK_EMAIL__USE_TLS=false
      export AUTHENTIK_EMAIL__USE_SSL=true
      ;;
    none)
      export AUTHENTIK_EMAIL__USE_TLS=false
      export AUTHENTIK_EMAIL__USE_SSL=false
      ;;
    *)
      export AUTHENTIK_EMAIL__USE_TLS=true
      export AUTHENTIK_EMAIL__USE_SSL=false
      ;;
  esac
fi

exec ak "$@"
