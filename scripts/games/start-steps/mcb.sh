#!/bin/sh
# OpsCrew's start step for Minecraft Bedrock (LinuxGSM's `mcbserver`). Right before the game
# starts, it completes the network settings in server.properties that players need to join. Then it
# hands over to the shared entrypoint, /usr/local/bin/opscrew-game-entrypoint.sh.
#
# `pnpm games:generate` copies this file from the catalog's `scripts/games/start-steps/` into the
# Minecraft Bedrock template. Edit it there and run the generator again; never edit the template's
# copy.
#
# Why: players connect first to TCP 19132, then over UDP to an address the server names. Mojang's
# guide in the server's download (bedrock_server_how_to.html, 1.26.71.1) says `server-public-ip`
# "Must be set if the server is behind a NAT, firewall, or any other network configuration that
# requires port forwarding". In a container it always is: without the line, the server names only
# its container's own address. LinuxGSM's server.properties doesn't have it.
#
# What it writes, each time the game starts:
# - `server-public-ip`: the address LinuxGSM looked up for its own messages, from the file LinuxGSM
#   keeps it in, /app/lgsm/tmp/publicip.json (info_game.sh, which runs before the game starts). It
#   takes an IP address only, no host name. It is written when the line is missing or empty, or
#   still holds the address this step wrote before (/data/.opscrew-public-ip), so it follows the
#   server to a new address. Any other value is the owner's and stays.
# - `server-ip=`, empty, when the line is missing: the server then listens on every interface.
# Without an address the game starts anyway, and the log says which line to set.
#
# How it runs at that moment (LinuxGSM v26.6.0, lgsm/modules/command_start.sh): LinuxGSM starts the
# game in tmux with the line "${preexecutable} ${executable} ${startparameters}". `preexecutable` is
# one of LinuxGSM's settings, which Bedrock's config doesn't set, so the value exported here reaches
# it. It names this script with `--launch-game`: run so, as the game's user and after LinuxGSM's
# install, update and lookup, the script completes the file and replaces itself with the game.
#
# Given arguments (one LinuxGSM command, such as `update`), it hands them over as they are.
#
# The game agent's token, GAMESRV_AGENT_TOKEN, is the agent worker's alone: it leaves the
# environment as this script starts.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -u

root=${OPSCREW_GAME_ROOT:-}
properties=$root${LGSM_SERVERFILES:-/data/serverfiles}/server.properties
lookup=$root/app/lgsm/tmp/publicip.json
ours=$root/data/.opscrew-public-ip
next=$root/usr/local/bin/opscrew-game-entrypoint.sh
self=$root/usr/local/bin/opscrew-game-start-step.sh

log() {
  printf 'OpsCrew: %s\n' "$1"
}

# Writes the missing lines to a copy, then the copy over the file, only when they differ.
complete() {
  set_now=$(sed -n 's/^server-public-ip=//p' "$properties" | tail -n 1 | tr -d '\r')
  address=
  if [ -z "$set_now" ] || [ "$set_now" = "$(cat "$ours" 2>/dev/null)" ]; then
    address=$(sed -n 's/^{"ip":"\([^"]*\)".*/\1/p' "$lookup" 2>/dev/null)
    case $address in
      *[!0-9a-fA-F.:]*) address= ;;
      *.*.*.* | *:*:*) ;;
      *) address= ;;
    esac
    if [ -z "$address" ] && [ -z "$set_now" ]; then
      log "LinuxGSM couldn't look up the server's public address, so players may not be able to join: set server-public-ip in server.properties to the IP address they connect to, then restart the game"
    fi
  fi
  new=$(mktemp) || return 1
  if [ -n "$address" ] && [ "$address" != "$set_now" ]; then
    grep -v '^server-public-ip=' "$properties" >"$new"
    printf 'server-public-ip=%s\n' "$address" >>"$new"
    printf '%s\n' "$address" >"$ours"
    log "wrote the server's public address to server.properties (server-public-ip)"
  else
    grep '' "$properties" >"$new"
  fi
  grep -q '^server-ip=' "$new" || printf 'server-ip=\n' >>"$new"
  cmp -s "$new" "$properties" || cat "$new" >"$properties"
  done=$?
  rm -f "$new"
  return "$done"
}

if [ "${1:-}" = --launch-game ]; then
  shift
  if [ -f "$properties" ]; then
    complete || log "couldn't complete server.properties, so players may not be able to join"
  fi
  exec "$@"
fi

unset GAMESRV_AGENT_TOKEN

preexecutable="$self --launch-game"
export preexecutable

exec "$next" "$@"
