#!/bin/sh
# Starts Sopel without its setup wizard, which needs a terminal.
set -eu
data=/home/sopel/.sopel

# Sopel starts only with a config file. This one is empty but for its section: each setting comes
# from a SOPEL_CORE_* variable, which Sopel reads before the file. Settings that the form doesn't have,
# such as a plugin's (`.set`, then `.save`), go in this file and are kept. A setting of the form counts
# only as the form has it: what `.set`, `.join` or `.part` changes there ends with the next restart or
# reconnect.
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
  # Without it SASL logs in as the nickname of the moment, which is `<nick>_` while the server still
  # holds the bot's dropped connection.
  export SOPEL_CORE_AUTH_USERNAME="$SOPEL_CORE_NICK"
fi

exec /home/sopel/.local/bin/sopel start
