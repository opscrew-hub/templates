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
# So each time the game starts, it writes the address LinuxGSM looked up for its own messages, from
# the file LinuxGSM keeps it in, /app/lgsm/tmp/publicip.json (info_game.sh, which runs before the
# game starts). It writes only when the line is missing or empty, or still holds the address this
# step wrote before (/data/.opscrew-public-ip), so it follows the server to a new address; it
# doesn't replace an IPv4 address with an IPv6 one, which not every player can reach. With any other
# value in the file, that is the owner's, and the file stays as it is. The line takes an IP address only: with a host name in it,
# the server doesn't start.
# LinuxGSM uses its answer for 24 hours, so this step removes that file whenever the container
# starts: a server whose address changed gets the new one at the next start.
# LinuxGSM asks over plain HTTP, so its answer isn't trusted: only one public IPv4 or IPv6 address
# counts. Without one, the address this step wrote last stays, or the log says which line to set.
# server.properties is replaced in one step, with its other lines, owner and mode; a link in its
# place is left alone. The game starts whatever fails here.
#
# How it runs at that moment (LinuxGSM v26.6.0, lgsm/modules/command_start.sh): LinuxGSM starts the
# game in tmux with the line "${preexecutable} ${executable} ${startparameters}". `preexecutable` is
# one of LinuxGSM's settings, which Bedrock's config doesn't set, so the image's value (the overlay's
# `launchThroughStep`; it is the Dockerfile's ENV) reaches it, also in a command run with
# `docker exec`. It names this script with `--launch-game`: run so, as the game's user and after
# LinuxGSM's install and lookup, the script completes the file and replaces itself with the game.
# With LinuxGSM's own `updateonstart` on, an update at that start empties the folder the answer is
# in, so the address then stays as it was.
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

# LinuxGSM starts to keep the game's output just after the game's start, so a line waits for that.
log() {
  sleep 1
  printf 'OpsCrew: %s\n' "$1"
}

# Whether $1 is one public IPv4 or IPv6 address, by IANA's special-purpose registries
# (https://www.iana.org/assignments/iana-ipv4-special-registry and iana-ipv6-special-registry). Of
# IPv6 only 2000::/3 is public, and 2002::/16 (6to4) is left out: it holds an IPv4 address.
is_public() {
  printf '%s\n' "$1" | awk '
    function ipv4(address, part, i) {
      if (split(address, part, ".") != 4) return 0
      for (i = 1; i <= 4; i++) if (part[i] !~ /^(0|[1-9][0-9]?[0-9]?)$/ || part[i] > 255) return 0
      if (part[1] == 0 || part[1] == 10 || part[1] == 127 || part[1] >= 224) return 0
      if (part[1] == 100 && part[2] >= 64 && part[2] <= 127) return 0
      if (part[1] == 169 && part[2] == 254) return 0
      if (part[1] == 172 && part[2] >= 16 && part[2] <= 31) return 0
      if (part[1] == 192 && (part[2] == 168 || (part[2] == 0 && (part[3] == 0 || part[3] == 2)))) return 0
      if (part[1] == 198 && (part[2] == 18 || part[2] == 19 || (part[2] == 51 && part[3] == 100))) return 0
      if (part[1] == 203 && part[2] == 0 && part[3] == 113) return 0
      return 1
    }
    function ipv6(address, part, count, groups, i, second) {
      address = tolower(address)
      if (address !~ /^[23][0-9a-f][0-9a-f][0-9a-f]:/ || address ~ /:::|::.*::|[^:]:$/) return 0
      count = split(address, part, ":")
      for (i = 1; i <= count; i++) {
        if (part[i] == "") continue
        if (part[i] !~ /^[0-9a-f][0-9a-f]?[0-9a-f]?[0-9a-f]?$/) return 0
        groups++
      }
      if (address ~ /::/ ? groups > 7 : groups != 8) return 0
      second = substr("000" part[2], length(part[2]))
      if (part[1] == "2001" && (second == "0db8" || second ~ /^0[01]/)) return 0
      if (part[1] == "3fff" && second ~ /^0/) return 0
      return part[1] != "2002"
    }
    { public = NR == 1 && (ipv4($0) || ipv6($0)) }
    END { exit !public }'
}

# The setting's line, up to its value.
line='^[[:blank:]]*server-public-ip[[:blank:]]*='

complete() {
  if [ -L "$properties" ]; then
    log "server.properties is a link, so the server's public address isn't written to it"
    return 0
  fi
  if [ ! -f "$properties" ]; then return 0; fi
  # The addresses the file's lines give; blanks around the name and the value don't count.
  given=$(tr -d '\r' <"$properties" | sed -n "s/$line[[:blank:]]*//p" | sed 's/[[:blank:]]*$//' | grep .)
  owners=$(printf '%s\n' "$given" | while IFS= read -r value; do
    [ -z "$value" ] || grep -qsxF -e "$value" "$ours" || echo yes
  done)
  if [ -n "$owners" ]; then return 0; fi
  set_now=$(printf '%s\n' "$given" | tail -n 1)
  address=$(sed -n 's/^{"ip":"\([^"]*\)".*/\1/p' "$lookup" 2>/dev/null)
  if ! is_public "$address"; then
    if [ -n "$set_now" ]; then
      log "LinuxGSM couldn't look up the server's public address, so the last one stays in server.properties (server-public-ip)"
    else
      log "LinuxGSM couldn't look up the server's public address, so players may not be able to join: set server-public-ip in server.properties to the IP address they connect to, then restart the game"
    fi
    return 0
  fi
  if [ "$address" = "$set_now" ]; then return 0; fi
  case $set_now in
    "" | *:*) ;;
    *) case $address in *:*) return 0 ;; esac ;;
  esac
  # The mark has the new address beside the old one first, so either is this step's if it ends here.
  # Then a copy with the file's own mode, renamed over it only when it is whole.
  new=$properties.opscrew
  if printf '%s\n' "$address" >>"$ours" && rm -rf "$new" && cp -p "$properties" "$new" && {
    grep -av "$line" "$properties"
    [ "$?" -le 1 ] && printf 'server-public-ip=%s\n' "$address"
  } >"$new" && mv -f "$new" "$properties"; then
    printf '%s\n' "$address" >"$ours"
    log "wrote the server's public address to server.properties (server-public-ip)"
    return 0
  fi
  rm -f "$new"
  return 1
}

if [ "${1:-}" = --launch-game ]; then
  shift
  # In a process of its own, so nothing in it can end this one before the game starts.
  (complete) || log "couldn't complete server.properties, so players may not be able to join"
  # LinuxGSM's own line is `/data/serverfiles/bedrock_server`; env also takes variables in front of
  # the program, which an owner may set there.
  exec env "$@"
fi

unset GAMESRV_AGENT_TOKEN

if [ "$#" -eq 0 ]; then rm -f -- "$lookup"; fi

exec "$next" "$@"
