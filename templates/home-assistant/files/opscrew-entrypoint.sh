#!/bin/sh
# Seeds `/config/configuration.yaml` with reverse-proxy trust on first boot, then execs Home Assistant.
set -eu
python3 /usr/local/bin/opscrew-init-config.py
exec "$@"
