#!/bin/sh
# Ensures Jellyfin's subdirectories exist inside the kept data folder and execs Jellyfin as PID 1.
set -eu
mkdir -p \
  "${JELLYFIN_DATA_DIR:-/srv/jellyfin/data/config}" \
  "${JELLYFIN_CONFIG_DIR:-/srv/jellyfin/data/config/config}" \
  "${JELLYFIN_LOG_DIR:-/srv/jellyfin/data/config/log}" \
  "${JELLYFIN_CACHE_DIR:-/srv/jellyfin/data/cache}" \
  "${JELLYFIN_MEDIA_DIR:-/srv/jellyfin/data/media}" || {
  echo "error: Jellyfin can't write to its data folder. Its files must belong to the user jellyfin (1000:1000)." >&2
  exit 1
}
exec "$@"
