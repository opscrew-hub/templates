#!/bin/sh
# Bridges OpsCrew's PostgreSQL, Valkey (REDIS_URL), reverse-proxy and optional SMTP variables
# into Nextcloud's official Docker entrypoint without echoing any secret.
set -eu

export OVERWRITEPROTOCOL=https
if [ -n "${NEXTCLOUD_TRUSTED_DOMAINS:-}" ] && [ -z "${OVERWRITEHOST:-}" ]; then
  export OVERWRITEHOST="${NEXTCLOUD_TRUSTED_DOMAINS}"
fi
if [ -z "${TRUSTED_PROXIES:-}" ]; then
  export TRUSTED_PROXIES="10.0.0.0/8 172.16.0.0/12 192.168.0.0/16"
fi

# Bridge OpsCrew's PostgreSQL variables (discrete DB_* take precedence over DATABASE_URL).
if [ -n "${DB_HOST:-}" ]; then
  export POSTGRES_HOST="${DB_HOST}:${DB_PORT:-5432}"
  export POSTGRES_DB="${DB_NAME:-nextcloud}"
  export POSTGRES_USER="${DB_USER:-nextcloud}"
  if [ -n "${DB_PASSWORD:-}" ]; then
    export POSTGRES_PASSWORD="${DB_PASSWORD}"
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
    *:*) ;;
    *) hostport="${hostport}:5432" ;;
  esac
  export POSTGRES_HOST="${hostport}"
  export POSTGRES_DB="${dbname}"
  export POSTGRES_USER="${dbuser}"
  export POSTGRES_PASSWORD="${dbpass}"
fi

# OpsCrew's one-off commands, such as opscrew-database: by full path on a server, inside `sh -c`
# in a Portainer stack.
case "${1:-}" in
  sh | /*) exec "$@" ;;
esac

# Bridge optional Valkey/Redis connection URL from REDIS_URL into Nextcloud's variables.
if [ -n "${REDIS_URL:-}" ] && [ -z "${REDIS_HOST:-}" ]; then
  r_rest="${REDIS_URL#*://}"
  r_hostpath="${r_rest}"
  case "${r_rest}" in
    *@*)
      r_creds="${r_rest%%@*}"
      r_hostpath="${r_rest#*@}"
      case "${r_creds}" in
        *:*)
          r_user="${r_creds%%:*}"
          r_pass="${r_creds#*:}"
          if [ -n "${r_user}" ]; then
            export REDIS_HOST_USER="${r_user}"
          fi
          if [ -n "${r_pass}" ]; then
            export REDIS_HOST_PASSWORD="${r_pass}"
          fi
          ;;
        *)
          export REDIS_HOST_PASSWORD="${r_creds}"
          ;;
      esac
      ;;
  esac
  r_hostport="${r_hostpath%%/*}"
  case "${r_hostport}" in
    *:*)
      export REDIS_HOST="${r_hostport%%:*}"
      export REDIS_HOST_PORT="${r_hostport#*:}"
      ;;
    *)
      export REDIS_HOST="${r_hostport}"
      export REDIS_HOST_PORT=6379
      ;;
  esac
fi

# Bridge optional SMTP settings into Nextcloud's smtp.config.php variables.
if [ -n "${SMTP_HOST:-}" ]; then
  if [ -n "${SMTP_FROM:-}" ]; then
    case "${SMTP_FROM}" in
      *@*)
        export MAIL_FROM_ADDRESS="${SMTP_FROM%%@*}"
        export MAIL_DOMAIN="${SMTP_FROM#*@}"
        ;;
    esac
  fi
  case "${SMTP_TLS:-}" in
    implicit) export SMTP_SECURE=ssl ;;
    *) export SMTP_SECURE="" ;;
  esac
fi

cd /var/www/html

# Files of another user, such as root's from an older release of this template, would stop the start
# below halfway, each time.
if [ -n "$(find . -maxdepth 1 ! -user www-data -print -quit)" ]; then
  echo "OpsCrew: files in the kept folder belong to another user than www-data, so Nextcloud can't start." >&2
  echo "If the first deploy never worked, remove the project with its data and create it again." >&2
  exit 1
fi

# An install that was stopped halfway leaves files, tables and maybe a configuration, and the image
# would then serve the open setup page. Without version.php it installs again instead.
finished=""
if php -r 'require "config/config.php"; exit(($CONFIG["installed"] ?? false) ? 0 : 1);' > /dev/null 2>&1; then
  finished=finished
fi
status=0
/usr/local/bin/opscrew-database start "$finished" || status=$?
case "$status" in
  0) ;;
  10) rm -f version.php config/config.php ;;
  # Nextcloud makes no user whose data folder exists already.
  11) rm -rf version.php config/config.php data ;;
  *) exit "$status" ;;
esac

# Another version than the image's: it is about to be upgraded (before-starting.sh).
if [ -f version.php ] && ! cmp -s version.php /usr/src/nextcloud/version.php; then
  touch config/opscrew-upgrading
fi

exec /entrypoint.sh "$@"
