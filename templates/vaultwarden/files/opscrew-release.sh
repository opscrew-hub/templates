#!/bin/sh
# Migrates Vaultwarden's database as its owner, before the new version starts.
#
# Vaultwarden has no command for that: it migrates when it starts. So this starts it once, out of
# reach and with a data folder of its own, until it answers. Each start also runs
# `CREATE TABLE IF NOT EXISTS`, which needs the right to create tables even when the table is there,
# so the running app's login gets that right on Vaultwarden's own first connection, which comes
# after the migrations. A migration that waits for a lock would hold up the deploy, so it gets 10 minutes.
set -eu
export DATABASE_CONN_INIT="DO \$\$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT USAGE, CREATE ON SCHEMA public TO app_runtime;
  END IF;
END \$\$"
export DATABASE_MIN_CONNS=1 DATABASE_MAX_CONNS=1 JOB_POLL_INTERVAL_MS=0
export ROCKET_ADDRESS=127.0.0.1 ROCKET_PORT=8099
export DATA_FOLDER=/tmp/opscrew-release I_REALLY_WANT_VOLATILE_STORAGE=true
mkdir -p "$DATA_FOLDER"

/vaultwarden &
pid=$!
seconds=0
until curl -fs -o /dev/null http://127.0.0.1:8099/alive; do
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "Vaultwarden could not migrate its database; its own message is above." >&2
    exit 1
  fi
  if [ "$seconds" -ge 600 ]; then
    kill "$pid"
    echo "Vaultwarden did not finish migrating its database within 10 minutes. Deploy again; if it stays, stop the app first." >&2
    exit 1
  fi
  seconds=$((seconds + 1))
  sleep 1
done
kill "$pid"
wait "$pid" || true
