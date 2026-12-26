#!/bin/sh
# Shared environment bridge sourced by Paperless-ngx's OpsCrew entrypoint.
# Maps OpsCrew's PostgreSQL, Valkey/Redis and optional SMTP variables into Paperless-ngx's
# configuration without echoing any secret.

export PAPERLESS_DATA_DIR="${PAPERLESS_DATA_DIR:-/usr/src/paperless/storage/data}"
export PAPERLESS_MEDIA_ROOT="${PAPERLESS_MEDIA_ROOT:-/usr/src/paperless/storage/media}"
export PAPERLESS_CONSUMPTION_DIR="${PAPERLESS_CONSUMPTION_DIR:-/usr/src/paperless/storage/consume}"

# The visitor's address (opscrew_visitor.py), besides the apps somebody added, such as a sign-in
# provider's.
export PAPERLESS_APPS="${PAPERLESS_APPS:+${PAPERLESS_APPS},}opscrew_visitor.VisitorConfig"

# Bridge OpsCrew's PostgreSQL variables (discrete DB_* take precedence over DATABASE_URL).
if [ -n "${DB_HOST:-}" ]; then
  export PAPERLESS_DBENGINE=postgresql
  export PAPERLESS_DBHOST="${DB_HOST}"
  export PAPERLESS_DBPORT="${DB_PORT:-5432}"
  export PAPERLESS_DBNAME="${DB_NAME:-paperless}"
  export PAPERLESS_DBUSER="${DB_USER:-paperless}"
  if [ -n "${DB_PASSWORD:-}" ]; then
    export PAPERLESS_DBPASS="${DB_PASSWORD}"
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
  export PAPERLESS_DBENGINE=postgresql
  export PAPERLESS_DBHOST="${dbhost}"
  export PAPERLESS_DBPORT="${dbport}"
  export PAPERLESS_DBNAME="${dbname}"
  export PAPERLESS_DBUSER="${dbuser}"
  export PAPERLESS_DBPASS="${dbpass}"
fi

# Bridge OpsCrew's Valkey/Redis URL into PAPERLESS_REDIS when not set explicitly.
if [ -n "${REDIS_URL:-}" ] && [ -z "${PAPERLESS_REDIS:-}" ]; then
  export PAPERLESS_REDIS="${REDIS_URL}"
fi

# Bridge optional SMTP settings with explicit TLS flags (TLS is never silently disabled).
if [ -n "${PAPERLESS_EMAIL_HOST:-}" ]; then
  case "${SMTP_TLS:-starttls}" in
    implicit)
      export PAPERLESS_EMAIL_USE_TLS=false
      export PAPERLESS_EMAIL_USE_SSL=true
      ;;
    starttls)
      export PAPERLESS_EMAIL_USE_TLS=true
      export PAPERLESS_EMAIL_USE_SSL=false
      ;;
    none)
      export PAPERLESS_EMAIL_USE_TLS=false
      export PAPERLESS_EMAIL_USE_SSL=false
      ;;
    *)
      echo "error: unsupported SMTP_TLS mode: ${SMTP_TLS}" >&2
      exit 1
      ;;
  esac
else
  unset PAPERLESS_EMAIL_USE_TLS PAPERLESS_EMAIL_USE_SSL
fi
