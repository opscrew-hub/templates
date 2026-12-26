#!/bin/sh
# OpsCrew's start step for Valheim (LinuxGSM's `vhserver`). It gives the server the password its
# players type to join, from the vault, at each start. When the BepInEx pack is in the server's
# folder, the game process starts with BepInEx's variables, so BepInEx loads, and with it the
# plugins in serverfiles/BepInEx/plugins; without the pack, it doesn't. Then the step hands over to
# the shared entrypoint, /usr/local/bin/opscrew-game-entrypoint.sh.
#
# `pnpm games:generate` copies this file from the catalog's `scripts/games/start-steps/` into the
# Valheim template. Edit it there and run the generator again; never edit the template's copy.
#
# The password is the variable VH_SERVER_PASSWORD. Valheim takes it as its start option
# `-password <password>` and doesn't start without one of at least 5 characters that isn't a part of
# its world's name, so neither does this script, which also wants visible ASCII characters, no
# space, and no `-` at the start. LinuxGSM's settings, its `details` and its logs never hold it. A
# password the owner set in LinuxGSM's config is used instead. For a start that goes around this
# script, LinuxGSM's own setting gives a password made at random at that moment; Project Zomboid's
# step, pz.sh, says more.
#
# BepInEx's variables, as BepInExPack_Valheim's start_server_bepinex.sh exports them (the pack:
# https://thunderstore.io/c/valheim/p/denikson/BepInExPack_Valheim/; read in its 5.4.2360 archive,
# https://thunderstore.io/package/download/denikson/BepInExPack_Valheim/5.4.2360/, on 2026-12-11;
# its README, "Configuration (Linux, server)", starts the server through that script):
#   DOORSTOP_ENABLED=1
#   DOORSTOP_TARGET_ASSEMBLY=./BepInEx/core/BepInEx.Preloader.dll
#   LD_LIBRARY_PATH="./doorstop_libs:$LD_LIBRARY_PATH"
#   LD_PRELOAD="libdoorstop_x64.so:$LD_PRELOAD"
#   SteamAppId=892970
# Its other line, LD_LIBRARY_PATH="./linux64:$LD_LIBRARY_PATH", LinuxGSM's fix_vh.sh exports at
# every start already. The paths are relative to the game's folder, where LinuxGSM starts the game.
#
# How all this reaches the game, and only the game (LinuxGSM v26.6.0, commit 9ca2e951c6e1, lgsm/modules/
# in https://github.com/GameServerManagers/LinuxGSM/tree/9ca2e951c6e15d4db7184a60e1fd8a831b2cdb0f):
# - command_start.sh changes to the game's folder (`cd "${executabledir}"`) and starts the game in
#   tmux with the line "${preexecutable} ${executable} ${startparameters}", which tmux runs through
#   the shell. `preexecutable` is one of LinuxGSM's settings; neither Valheim's _default.cfg nor
#   LinuxGSM's common and instance config templates set it, so the image's value (the overlay's
#   `launchThroughStep`; it is the Dockerfile's ENV) reaches LinuxGSM's own Bash as it is, also in
#   a command run with `docker exec`. A `preexecutable` set in LinuxGSM's config would replace
#   it, so this script doesn't start the game then.
# - That value names this script with `--launch-game`. Run so, as the game's user, it checks for the
#   pack at the moment the game starts, after LinuxGSM's install and update and the mod install
#   script (which unpacks a newly pinned pack at that same start), sets the variables when the pack
#   is there, and replaces itself with the game.
# - So no other process gets them. An LD_PRELOAD exported to LinuxGSM would preload Doorstop into
#   tmux and every command LinuxGSM runs from the game's folder; fix_vh.sh puts LD_PRELOAD into
#   `preexecutable` for that reason too.
# - fix_vh.sh sets the same variables only when LinuxGSM's own mods list, installed-mods.txt, names
#   `bepinexvh`; the mod install script doesn't write that list, and this script doesn't rely on it.
#
# The pack is there when serverfiles/BepInEx/core/BepInEx.Preloader.dll is a plain file and neither
# it nor BepInEx or BepInEx/core is a symbolic link, so a link never points the check out of
# serverfiles.
#
# Given arguments (one LinuxGSM command, such as `update`), it hands them over as they are.
#
# The game agent's token, GAMESRV_AGENT_TOKEN, is the agent worker's alone: it leaves the
# environment as this script starts.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -u

unset GAMESRV_AGENT_TOKEN

root=${OPSCREW_GAME_ROOT:-}
serverfiles=$root${LGSM_SERVERFILES:-/data/serverfiles}
next=$root/usr/local/bin/opscrew-game-entrypoint.sh
server=${GAMESERVER:-vhserver}
config=$root/data/config-lgsm/$server

password=${VH_SERVER_PASSWORD:-}
# What the random value of LinuxGSM's own setting begins with.
unused=not-used-

# Ends the start unless the password is one the server can use. It never prints the password.
check_password() {
  LC_ALL=C
  case $password in
    "") problem="isn't set" ;;
    -* | *[![:graph:]]*) problem="has a space or another character that can't be used, or begins with '-'" ;;
    *)
      [ "${#password}" -lt 5 ] || return 0
      problem="is shorter than 5 characters"
      ;;
  esac
  printf 'OpsCrew: %s\n' "Valheim doesn't start: its password (VH_SERVER_PASSWORD) $problem. Set it in the project's secrets, then deploy again." >&2
  exit 1
}

# The files of LinuxGSM's config that are the owner's and set $1, one path a line.
files_with() {
  for file in "$config/common.cfg" "$config/secrets-common.cfg" "$config/$server.cfg" "$config/secrets-$server.cfg"; do
    if grep -qs "^[[:blank:]]*$1=" "$file"; then printf '%s\n' "$file"; fi
  done
}

# Ends the start when LinuxGSM's config has the game started without this script.
check_launch() {
  replaced=$(files_with preexecutable | head -n 1)
  [ -n "$replaced" ] || return 0
  printf 'OpsCrew: %s\n' "Valheim doesn't start: ${replaced#"$root"} sets preexecutable, so the game would start without the project's password. Remove that line, then start the app again." >&2
  exit 1
}

# Has LinuxGSM's own setting be a new random value each time LinuxGSM reads it, unless the owner set
# one: a line at the end of the last config file LinuxGSM reads, so it sees what every other line
# gave. No password is stored. A copy with the file's other lines, owner and mode replaces it only
# when it is whole; a link in its place is left alone. The game starts through this script whatever
# fails here.
random_setting() {
  last=$config/secrets-$server.cfg
  new=$last.opscrew
  setting=serverpassword
  line=$(cat <<LINES
# The password players type is the project's secret VH_SERVER_PASSWORD, unless you set one in these files.
case \${$setting:-} in "" | "\$(sed -n 's/^$setting="\([^"]*\)".*/\1/p' "\${configdirserver}/_default.cfg")") $setting="$unused\$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')" ;; esac
LINES
  )
  if [ -f "$last" ] && [ "$(tail -n 2 "$last")" = "$line" ]; then return 0; fi
  if [ ! -L "$config" ] && [ ! -L "$last" ] && mkdir -p "$config" && rm -f "$new" &&
    { [ ! -f "$last" ] || cp -p "$last" "$new"; } &&
    { [ ! -f "$last" ] || grep -vxF -e "$line" "$last" || :; printf '%s\n' "$line"; } >"$new" &&
    mv -f "$new" "$last"; then
    return 0
  fi
  rm -f "$new"
  printf 'OpsCrew: %s\n' "couldn't write to ${last#"$root"}" >&2
}

# Says $1 in the game's console log. LinuxGSM starts that log just after it starts the game, so an
# earlier line would be lost.
log_launch() {
  sleep 1
  printf 'OpsCrew: %s\n' "$1"
}

if [ "${1:-}" = --launch-game ]; then
  shift
  (check_password) || exit 1
  unset VH_SERVER_PASSWORD

  # The game's arguments without the option; `configured` is the password LinuxGSM's settings give,
  # `world` the world's name. A word after `-password` that begins with `-` is the next option:
  # there is no password.
  configured= world= before=
  left=$#
  while [ "$left" -gt 0 ]; do
    argument=$1
    shift
    left=$((left - 1))
    if [ "$before" = -world ]; then world=$argument; fi
    before=$argument
    if [ "$argument" != -password ]; then
      set -- "$@" "$argument"
      continue
    fi
    [ "$left" -gt 0 ] || continue
    case $1 in
      -*) ;;
      *)
        configured=$1
        shift
        left=$((left - 1))
        # LinuxGSM's settings have none.
        if [ "$left" -gt 0 ] && [ "$configured $1" = "NOT SET" ]; then
          configured=
          shift
          left=$((left - 1))
        fi
        ;;
    esac
  done

  # LinuxGSM's own setting isn't the owner's.
  case $configured in "$unused"*) configured= ;; esac
  setting=serverpassword
  default=$(sed -n "s/^$setting=\"\([^\"]*\)\".*/found \1/p" "$config/_default.cfg" 2>/dev/null)
  if [ -n "$configured" ] && [ -n "$default" ] && [ "found $configured" != "$default" ]; then
    log_launch "the password players type is the one set in LinuxGSM's config"
    password=$configured
    problem="the password in LinuxGSM's config is a part of the world's name. Set another there, then start the app again"
  else
    problem="its password (VH_SERVER_PASSWORD) is a part of the world's name. Set another in the project's secrets, then deploy again"
  fi
  case $world in
    *"$password"*)
      log_launch "Valheim doesn't start: $problem."
      exit 1
      ;;
  esac
  set -- "$@" -password "$password"

  bepinex=$serverfiles/BepInEx
  preloader=$bepinex/core/BepInEx.Preloader.dll
  if [ -f "$preloader" ] && [ ! -L "$bepinex" ] && [ ! -L "$bepinex/core" ] &&
    [ ! -L "$preloader" ]; then
    log_launch "BepInEx is in the server's folder, so Valheim starts with it"
    export DOORSTOP_ENABLED=1
    export DOORSTOP_TARGET_ASSEMBLY=./BepInEx/core/BepInEx.Preloader.dll
    export LD_LIBRARY_PATH="./doorstop_libs:${LD_LIBRARY_PATH:-}"
    export LD_PRELOAD="libdoorstop_x64.so:${LD_PRELOAD:-}"
    export SteamAppId=892970
  fi
  exec "$@"
fi

# First, so a start this script refuses has it too.
random_setting

if [ "$#" -eq 0 ]; then
  (check_password) || exit 1
  (check_launch) || exit 1
fi

exec "$next" "$@"
