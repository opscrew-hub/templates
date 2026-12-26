#!/bin/sh
# The `steamcmd` command: SteamCMD from the image, copied to the user's home the first time.
# SteamCMD updates itself in the folder it runs from, and the image's own is read-only to the game.
set -eu

copy=$HOME/steamcmd
if [ ! -f "$copy/steamcmd.sh" ]; then
  rm -rf "$copy" "$copy.new"
  cp -R "${OPSCREW_GAME_ROOT:-}/opt/steamcmd" "$copy.new"
  chmod -R u+w "$copy.new"
  mv "$copy.new" "$copy"
fi
exec bash "$copy/steamcmd.sh" "$@"
