#!/bin/sh
# Shared environment bridge sourced by Forgejo's OpsCrew entrypoint and release command.
# Maps OpsCrew's PostgreSQL and SMTP variables into Forgejo's `FORGEJO__*` environment-to-ini
# variables without echoing any secret.

# Lock the web installer so no public setup page stays open and `/api/healthz` checks the database.
export FORGEJO__security__INSTALL_LOCK=true
export FORGEJO__server__DISABLE_SSH=true
export FORGEJO__server__START_SSH_SERVER=false
export FORGEJO__server__HTTP_PORT=3000

if [ -n "${FORGEJO_SECRET_KEY:-}" ]; then
  export FORGEJO__security__SECRET_KEY="${FORGEJO_SECRET_KEY}"
fi

# Bridge OpsCrew's PostgreSQL variables (discrete DB_* take precedence over DATABASE_URL).
if [ -n "${DB_HOST:-}" ]; then
  export FORGEJO__database__DB_TYPE=postgres
  export FORGEJO__database__HOST="${DB_HOST}:${DB_PORT:-5432}"
  export FORGEJO__database__NAME="${DB_NAME:-forgejo}"
  export FORGEJO__database__USER="${DB_USER:-forgejo}"
  if [ -n "${DB_PASSWORD:-}" ]; then
    export FORGEJO__database__PASSWD="${DB_PASSWORD}"
  fi
elif [ -n "${DATABASE_URL:-}" ]; then
  # Note: parses postgres[ql]://user:pass@host[:port]/dbname[?query] without percent-decoding
  # credentials; safe for OpsCrew's generated hex32 passwords (discrete DB_* take precedence).
  rest="${DATABASE_URL#*://}"
  creds="${rest%%@*}"
  hostpath="${rest#*@}"
  hostport="${hostpath%%/*}"
  dbwithquery="${hostpath#*/}"
  dbname="${dbwithquery%%\?*}"
  dbuser="${creds%%:*}"
  dbpass="${creds#*:}"
  case "${hostport}" in
    *:*) ;;
    *) hostport="${hostport}:5432" ;;
  esac
  export FORGEJO__database__DB_TYPE=postgres
  export FORGEJO__database__HOST="${hostport}"
  export FORGEJO__database__NAME="${dbname}"
  export FORGEJO__database__USER="${dbuser}"
  export FORGEJO__database__PASSWD="${dbpass}"
fi

# Bridge optional SMTP settings from OpsCrew's shared SMTP contract.
if [ -n "${SMTP_HOST:-}" ]; then
  export FORGEJO__mailer__ENABLED=true
  export FORGEJO__mailer__SMTP_ADDR="${SMTP_HOST}"
  export FORGEJO__mailer__SMTP_PORT="${SMTP_PORT:-587}"
  export FORGEJO__mailer__PROTOCOL="${SMTP_PROTOCOL:-smtp+starttls}"
  export FORGEJO__mailer__FROM="${SMTP_FROM:-}"
  if [ -n "${SMTP_USERNAME:-}" ]; then
    export FORGEJO__mailer__USER="${SMTP_USERNAME}"
    if [ -n "${SMTP_PASSWORD:-}" ]; then
      export FORGEJO__mailer__PASSWD="${SMTP_PASSWORD}"
    fi
  fi
fi
