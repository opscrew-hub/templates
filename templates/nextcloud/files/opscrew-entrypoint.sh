#!/bin/sh
# Bridges OpsCrew's PostgreSQL, Valkey (REDIS_URL), reverse-proxy and optional SMTP variables
# into Nextcloud's official Docker entrypoint without echoing any secret.
set -eu

export OVERWRITEPROTOCOL=https
if [ -n "${NEXTCLOUD_TRUSTED_DOMAINS:-}" ] && [ -z "${OVERWRITEHOST:-}" ]; then
  export OVERWRITEHOST="${NEXTCLOUD_TRUSTED_DOMAINS}"
fi
# Nextcloud reads the visitor's address from OpsCrew's proxy only.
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

# How far Nextcloud's own configuration is: 0 complete, 3 without a finished install, any other
# number when it can't be read.
configured() {
  [ -e config/config.php ] || return 3
  php -r 'require "config/config.php"; exit(($CONFIG["installed"] ?? false) ? 0 : 3);' > /dev/null 2>&1
}

# The worker `jobs`: Nextcloud's background jobs every 5 minutes, as its manual asks. It waits while
# Nextcloud isn't installed yet or is being upgraded, and holds a lock while they run, which an
# upgrade waits for. The image asks its containers to stop with WINCH, as Apache wants it: the jobs
# that run then may finish, and no new ones start.
if [ "${1:-}" = jobs ]; then
  stopping=""
  pause=""
  trap 'stopping=1; [ -z "$pause" ] || kill "$pause" 2> /dev/null || :' TERM INT WINCH
  while [ -z "$stopping" ]; do
    if configured; then
      flock config/opscrew-jobs.lock sh -c '[ -e config/opscrew-upgrading ] || exec php -f cron.php' &
      run=$!
      code=0
      wait "$run" || code=$?
      # A stop signal ends `wait`, not the jobs.
      while kill -0 "$run" 2> /dev/null; do
        code=0
        wait "$run" || code=$?
      done
      [ "$code" = 0 ] || echo "OpsCrew: the background jobs failed; the next run is in 5 minutes." >&2
    fi
    [ -z "$stopping" ] || break
    sleep 300 &
    pause=$!
    [ -z "$stopping" ] || kill "$pause"
    wait "$pause" || :
    pause=""
  done
  exit 0
fi

# Files of another user, such as root's from an older release of this template, would stop the start
# below halfway, each time.
if [ -n "$(find . -maxdepth 1 ! -user www-data -print -quit)" ]; then
  echo "OpsCrew: files in the kept folder belong to another user than www-data, so Nextcloud can't start." >&2
  echo "If the first deploy never worked, remove the project with its data and create it again." >&2
  exit 1
fi

# What the kept folder holds when Nextcloud isn't installed: `empty`, `partial` for only what an
# install that was stopped leaves, or `used` for anything else, such as someone's own files. The
# image's first install deletes everything it doesn't bring itself, except in `config`, `data`,
# `custom_apps` and `themes`, and this script empties `data` after a stopped one.
kept() {
  for path in * .[!.]* ..?* apps/*; do
    if [ ! -e "$path" ] && [ ! -L "$path" ]; then
      continue
    fi
    if [ ! -e "/usr/src/nextcloud/$path" ] && [ "$path" != nextcloud-init-sync.lock ]; then
      echo "OpsCrew: not Nextcloud's own: $path" >&2
      echo used
      return
    fi
  done
  found=empty
  if [ -e config/config.php ]; then
    found=partial
  fi
  for path in data/* data/.[!.]* data/..?*; do
    if [ ! -e "$path" ] && [ ! -L "$path" ]; then
      continue
    fi
    found=partial
    case "${path#data/}" in
      .htaccess | .ncdata | index.html | nextcloud.log | appdata_*) ;;
      "$NEXTCLOUD_ADMIN_USER")
        # The install makes the administrator's folder, but puts no file in it.
        if [ -n "$(find "$path" ! -type d -print -quit)" ]; then
          found=used
          break
        fi
        ;;
      *)
        found=used
        break
        ;;
    esac
  done
  if [ "$found" = used ]; then
    echo "OpsCrew: not from a stopped install: $path" >&2
  fi
  echo "$found"
}

# A complete configuration always wins. Without one, the image installs Nextcloud when version.php is
# missing, and else would serve the open setup page.
state=0
configured || state=$?
if [ "$state" = 0 ] && [ ! -f version.php ]; then
  echo "OpsCrew: Nextcloud's configuration is there, but its version.php isn't, so nothing was installed or removed. Restore a snapshot, or put version.php of the version that ran back." >&2
  exit 1
fi
if [ "$state" != 0 ]; then
  folder=used
  if [ "$state" = 3 ]; then
    folder="$(kept)"
  else
    echo "OpsCrew: config/config.php can't be read." >&2
  fi
  # The install takes the administrator's password as an argument, which other programs on the server
  # can read, so it gets a throwaway one. `before-starting.sh` sets the real one.
  : "${NEXTCLOUD_ADMIN_PASSWORD:?is missing}"
  throwaway="$(php -r 'echo bin2hex(random_bytes(24));')"
  export OPSCREW_ADMIN_PASSWORD="$NEXTCLOUD_ADMIN_PASSWORD"
  export NEXTCLOUD_ADMIN_PASSWORD="$throwaway"
  status=0
  /usr/local/bin/opscrew-database start "$folder" || status=$?
  case "$status" in
    10) rm -f version.php ;;
    # Only what the stopped install made is left here. Nextcloud makes no user whose data folder
    # exists already.
    11) rm -rf version.php config/config.php data ;;
    *) exit 1 ;;
  esac
fi

# The image is about to upgrade Nextcloud (before-starting.sh). It refuses an older version than the
# kept one, and a jump of more than one major version: then there is no mark, and the version that
# runs keeps its background jobs.
upgrades() {
  php -r '
    require "version.php"; $kept = $OC_Version;
    require "/usr/src/nextcloud/version.php"; $new = $OC_Version;
    exit(version_compare(implode(".", $new), implode(".", $kept), ">") && $new[0] <= $kept[0] + 1 ? 0 : 1);'
}
if [ -f version.php ] && [ ! -e config/opscrew-upgrading ] && upgrades; then
  touch config/opscrew-upgrading
  # No new background jobs start now; the ones that run get two minutes.
  flock --timeout 120 config/opscrew-jobs.lock true ||
    echo "OpsCrew: background jobs still run after 2 minutes; upgrading anyway." >&2
fi

exec /entrypoint.sh "$@"
