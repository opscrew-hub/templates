#!/bin/sh
# Starts Sopel without its setup wizard, which needs a terminal.
set -eu
data=/home/sopel/.sopel

# Sopel starts only with a config file. This one is empty but for its section: each setting comes
# from a SOPEL_CORE_* variable, which Sopel reads before the file. What the owner changes over IRC
# (`.set`, then `.save`) and settings for plugins go in this file and are kept.
if [ ! -s "$data/default.cfg" ]; then
  umask 077
  printf '[core]\n' > "$data/default.cfg.new"
  mv "$data/default.cfg.new" "$data/default.cfg"
fi

# A container that was killed leaves its pid file, and Sopel, the same pid again, would refuse to start.
rm -f "$data/sopel.pid"

# Sopel wants one channel per line; the form gives them in one line.
if [ -n "${SOPEL_CORE_CHANNELS:-}" ]; then
  SOPEL_CORE_CHANNELS=$(printf '%s' "$SOPEL_CORE_CHANNELS" | tr ',' '\n')
  export SOPEL_CORE_CHANNELS
fi

# A login without its password would send the word "None" to the network.
if [ -z "${SOPEL_CORE_AUTH_PASSWORD:-}" ]; then
  unset SOPEL_CORE_AUTH_PASSWORD
elif [ -n "${SOPEL_LOGIN:-}" ]; then
  export SOPEL_CORE_AUTH_METHOD="$SOPEL_LOGIN"
fi

exec /home/sopel/.local/bin/sopel start
