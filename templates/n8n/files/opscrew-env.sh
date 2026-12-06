#!/bin/sh
# Shared environment bridge sourced by n8n's OpsCrew entrypoint and release command.
# Maps OpsCrew's PostgreSQL and SMTP variables into n8n's configuration without echoing any secret.

export N8N_PORT="${N8N_PORT:-5678}"
export N8N_PROTOCOL="${N8N_PROTOCOL:-https}"
export N8N_PROXY_HOPS="${N8N_PROXY_HOPS:-1}"

if [ -n "${N8N_WEBHOOK_URL:-}" ] && [ -z "${WEBHOOK_URL:-}" ]; then
  export WEBHOOK_URL="${N8N_WEBHOOK_URL}"
fi

# Bridge OpsCrew's PostgreSQL variables (discrete DB_* take precedence over DATABASE_URL).
if [ -n "${DB_HOST:-}" ]; then
  export DB_TYPE=postgresdb
  export DB_POSTGRESDB_HOST="${DB_HOST}"
  export DB_POSTGRESDB_PORT="${DB_PORT:-5432}"
  export DB_POSTGRESDB_DATABASE="${DB_NAME:-n8n}"
  export DB_POSTGRESDB_USER="${DB_USER:-n8n}"
  if [ -n "${DB_PASSWORD:-}" ]; then
    export DB_POSTGRESDB_PASSWORD="${DB_PASSWORD}"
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
  export DB_TYPE=postgresdb
  export DB_POSTGRESDB_HOST="${dbhost}"
  export DB_POSTGRESDB_PORT="${dbport}"
  export DB_POSTGRESDB_DATABASE="${dbname}"
  export DB_POSTGRESDB_USER="${dbuser}"
  export DB_POSTGRESDB_PASSWORD="${dbpass}"
fi

# Bridge optional SMTP settings with explicit TLS flags (TLS is never silently disabled).
if [ -n "${N8N_SMTP_HOST:-}" ]; then
  export N8N_EMAIL_MODE=smtp
  case "${SMTP_TLS:-starttls}" in
    implicit)
      export N8N_SMTP_SSL=true
      export N8N_SMTP_STARTTLS=false
      ;;
    starttls)
      export N8N_SMTP_SSL=false
      export N8N_SMTP_STARTTLS=true
      ;;
    none)
      export N8N_SMTP_SSL=false
      export N8N_SMTP_STARTTLS=false
      ;;
    *)
      echo "error: unsupported SMTP_TLS mode: ${SMTP_TLS}" >&2
      exit 1
      ;;
  esac
else
  export N8N_EMAIL_MODE=""
fi
