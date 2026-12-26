#!/bin/sh
# Starts one part of the Panel: `web`, `worker`, `scheduler` or `release`. It turns OpsCrew's
# variables into the Panel's own first, and prints none of them.
set -eu
cd /app

# Laravel's AES-256 key is exactly 32 bytes, written `base64:<...>`. The vault's secret may be any
# text, so the key is its SHA-256: the same secret gives the same key on every deploy and in every
# container. A secret that already is a Laravel key is used as it is.
: "${APP_KEY:?APP_KEY is missing: set it in the vault}"
: "${HASHIDS_SALT:?HASHIDS_SALT is missing: set it in the vault}"
case "$APP_KEY" in
  base64:*) ;;
  *)
    derived="$(php -r 'echo "base64:", base64_encode(hash("sha256", (string) getenv("APP_KEY"), true));')"
    export APP_KEY="${derived}"
    ;;
esac

# OpsCrew's names for the database, when it gives them one by one; the Panel reads DATABASE_URL
# itself, and it would win over them.
if [ -n "${DB_HOST:-}" ]; then
  export DB_DATABASE="${DB_DATABASE:-${DB_NAME:-}}"
  export DB_USERNAME="${DB_USERNAME:-${DB_USER:-}}"
  unset DATABASE_URL
fi

# Without an SMTP server, mail is dropped: the Panel's default would try 127.0.0.1, and its `log`
# mailer would write password reset links to the log.
if [ -n "${MAIL_HOST:-}" ]; then
  export MAIL_MAILER=smtp
else
  export MAIL_MAILER=array
fi

# The Panel can't boot without Redis, which may still be starting beside it (after the server's own
# restart, say): waits up to 30 seconds, then lets the Panel say what is wrong.
wait_for_redis() {
  php -r '
    for ($i = 0; $i < 30; $i++) {
      if (@fsockopen(getenv("REDIS_HOST"), (int) getenv("REDIS_PORT"), $code, $message, 1)) exit(0);
      sleep(1);
    }
    fwrite(STDERR, "Redis does not answer yet.\n");
  '
}

case "${1:-web}" in
  web)
    wait_for_redis
    # The image's own step: rebuilds Laravel's caches from this container's environment.
    /bin/ash /app/.github/docker/optimize.sh
    exec supervisord -n -c /etc/supervisord.conf
    ;;
  worker)
    wait_for_redis
    # The image's own queue worker command.
    exec php artisan queue:work --queue=high,standard,low --sleep=3 --tries=3 --timeout=60
    ;;
  scheduler)
    wait_for_redis
    exec php artisan schedule:work
    ;;
  release)
    # OpsCrew runs this before it starts the containers beside the app, so it must not need Redis.
    export CACHE_STORE=array SESSION_DRIVER=array QUEUE_CONNECTION=sync MAIL_MAILER=array
    # One release at a time: a second one would take the first for a stopped install. The lock goes
    # with the process, however it ends.
    exec 9> storage/app/.opscrew-release.lock
    flock 9
    php opscrew-admin.php prepare
    php artisan migrate --seed --force --no-interaction
    exec php opscrew-admin.php administrator
    ;;
  *)
    exec "$@"
    ;;
esac
