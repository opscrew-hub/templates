#!/bin/sh
# OpsCrew's start step for FiveM (LinuxGSM's `fivemserver`). It hands FXServer the Cfx.re license
# key from the vault without writing the key into the server's data, its configs or a log, then
# hands over to the shared entrypoint, /usr/local/bin/opscrew-game-entrypoint.sh.
#
# `pnpm games:generate` copies this file from the catalog's `scripts/games/start-steps/` into the
# FiveM template. Edit it there and run the generator again; never edit the template's copy.
#
# Why (LinuxGSM v26.6.0): LinuxGSM starts FXServer with `+exec server.cfg`, and its check_config.sh
# refuses to start FiveM unless serverfiles/server.cfg holds a non-empty `sv_licenseKey` line.
# LinuxGSM's own way puts the key itself there, and its backups then carry the key. FXServer reads
# no environment variable for it.
#
# At each start, before the game starts:
# - a first start installs the game first (LinuxGSM's `auto-install`, as the image's own first start
#   would), so its server.cfg exists. The mark /data/.opscrew-installing is there from before that
#   install until it succeeded, as in the shared entrypoint: a start that finds it installs again,
#   with a resources folder that was cut off while it unpacked set aside first;
# - server.cfg gets, once, at its end, a comment and two fixed lines that name no key:
#   `sv_licenseKey "from-vault"`, which passes LinuxGSM's check, then
#   `exec /run/opscrew-fivem/license.cfg`, which FXServer runs after it, so the key there wins
#   (FXServer's reading of an absolute path is still to be checked live; see the template's notes).
#   A start that finds both the placeholder and the `exec` line changes nothing; otherwise the
#   step's lines go back at the end, once each. Every other line is the operator's and is left as
#   it is;
# - the key, from the variable FIVEM_LICENSE_KEY the vault fills, goes into
#   /run/opscrew-fivem/license.cfg: outside /data, so never in LinuxGSM's backups or in OpsCrew's
#   backups and snapshots of the game data; in a folder only the game's user may open, the file
#   readable by that user alone (0600), gone with the container. A missing key, or one with a
#   character other than letters, digits, `.`, `_` or `-` (the file is FXServer's commands, so
#   nothing else may reach it), writes no file: FXServer then reads the placeholder, fails its
#   license check, and this script says why. The key is never printed, and FIVEM_LICENSE_KEY
#   leaves the environment as this script starts, so LinuxGSM (its install included), its cron
#   jobs, FXServer and its resources never inherit it.
# Given arguments (one LinuxGSM command, such as `update`), it only hands over, without the key's
# variable.
#
# The game agent's token, GAMESRV_AGENT_TOKEN, is the agent worker's alone: it leaves the
# environment as this script starts too, before LinuxGSM's install, so nothing here inherits it.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -u

# The key, out of the environment at once, so nothing this script starts inherits it.
key=${FIVEM_LICENSE_KEY:-}
unset FIVEM_LICENSE_KEY
unset GAMESRV_AGENT_TOKEN

root=${OPSCREW_GAME_ROOT:-}
serverfiles=$root${LGSM_SERVERFILES:-/data/serverfiles}
server_cfg=$serverfiles/server.cfg
linuxgsm=$root/app/entrypoint.sh
next=$root/usr/local/bin/opscrew-game-entrypoint.sh
installing=$root/data/.opscrew-installing
resources_aside=$root/data/.opscrew-fivem-resources
# LinuxGSM's names, as in the shared entrypoint.
session=${GAMESERVER:-fivemserver}
data_dir=$root${LGSM_DATADIR:-/app/lgsm/data}
game_user=${USER:-linuxgsm}

# The key's file as FXServer names it, and where this script writes it.
key_path=/run/opscrew-fivem/license.cfg
key_dir=$root/run/opscrew-fivem
key_file=$root$key_path

# The game's user's ids, as LinuxGSM's entrypoint sets them (usermod) from the image's UID and GID.
owner=${UID:-1000}:${GID:-1000}

# The lines this script puts in server.cfg.
note='# OpsCrew: FXServer reads the Cfx.re license key from the vault at each start; keep these lines.'
placeholder='sv_licenseKey "from-vault"'
exec_line="exec $key_path"

# The characters of a key, spelled out so no locale's ranges widen them (in three parts: one run of
# all 62 would read as an opaque token to a secret scanner).
upper=ABCDEFGHIJKLMNOPQRSTUVWXYZ
lower=abcdefghijklmnopqrstuvwxyz
digits=0123456789
alnum=$upper$lower$digits

log() {
  printf 'OpsCrew: %s\n' "$1"
}

if [ "$#" -gt 0 ]; then
  exec "$next" "$@"
fi

# FiveM's base resources. LinuxGSM (update_fivem.sh) fetches them only where there is no resources
# folder, and writes its version file once they are complete. So an install cut off before that may
# have left half a folder, which the next one would keep: it is set aside first, and what the new
# folder lacks is copied back from it after the install. All as the game's user, whose files they
# are. The shared entrypoint has the same two functions.
set_resources_aside() {
  if [ ! -d "$serverfiles/resources" ]; then return 0; fi
  if [ "$data_dir/$session-fivem-version" -nt "$installing" ]; then return 0; fi
  # Into a folder an earlier try set aside, where there is one; a file it has stays unless this
  # one is newer.
  gosu "$game_user" sh -c 'if [ ! -d "$2" ]; then exec mv -T -- "$1" "$2"; fi
cp -au -- "$1/." "$2/" && rm -rf -- "$1"' sh "$serverfiles/resources" "$resources_aside" && return 0
  log "couldn't set FiveM's half-unpacked resources folder aside, so LinuxGSM can't fetch it again yet"
  return 1
}
put_resources_back() {
  if [ ! -d "$resources_aside" ]; then return 0; fi
  # What cp says isn't used, because its exit status for a file it left alone differs by version:
  # the folder goes only when the new one holds every file of it unchanged.
  gosu "$game_user" sh -c 'cp -an -- "$1/." "$2/" 2>/dev/null
(cd -- "$1" && find . ! -type d -exec sh -c "for file; do cmp -s -- \"\$file\" \"\$0/\$file\" || exit 1; done" "$2" {} +) &&
  rm -rf -- "$1"' sh "$resources_aside" "$serverfiles/resources" ||
    log "a file in the resources folder from before the install differs from the new one, so that folder stays in /data/.opscrew-fivem-resources: take what you need from it, then remove it"
}

# A first start, or one after an install that didn't finish: install it now. As in the shared
# entrypoint, the files LinuxGSM downloaded for itself go first then: it takes any for a whole one.
again=
if [ -e "$installing" ]; then again=1; fi
if [ -n "$again" ] || [ -z "$(ls -A -- "$serverfiles" 2>/dev/null)" ]; then
  if [ -n "$again" ]; then
    log "FiveM's first install didn't finish, so LinuxGSM installs it again; your own files stay"
    gosu "$game_user" sh -c 'rm -rf -- "$1/tmp/"* "$1/config-default/config-lgsm/$2/_default.cfg"' \
      sh "$root/app/lgsm" "$session"
  else
    log "installing FiveM before its first start, so its server.cfg can take the license key's lines"
    mkdir -- "$installing" ||
      log "couldn't mark the install as started, so one that is cut off isn't run again"
  fi
  status=1
  if [ -z "$again" ] || set_resources_aside; then
    /bin/bash "$linuxgsm" auto-install
    status=$?
  fi
  # 3 is LinuxGSM's "completed with warnings".
  if [ "$status" -ne 0 ] && [ "$status" -ne 3 ]; then
    log "LinuxGSM's install failed (exit status $status); the start goes on and LinuxGSM says what is missing"
  else
    put_resources_back
    rm -rf -- "$installing"
  fi
fi

# server.cfg's lines, once: rewritten unless both the placeholder and the `exec` line are there. A
# line read with a trailing carriage return or spaces still counts. grep reads the file as bytes
# (`LC_ALL=C`, `-a`): under a UTF-8 locale a line in another encoding would make it binary, and the
# rewrite would drop that line.
if [ ! -f "$server_cfg" ]; then
  log "there is no $server_cfg, so FXServer has nowhere to read the license key from; LinuxGSM's install writes it"
elif ! LC_ALL=C grep -aqx -e "sv_licenseKey \"from-vault\"[[:space:]]*" -- "$server_cfg" ||
  ! LC_ALL=C grep -aqx -e "exec /run/opscrew-fivem/license\.cfg[[:space:]]*" -- "$server_cfg"; then
  kept=$(mktemp) || kept=
  if [ -n "$kept" ] &&
    {
      LC_ALL=C grep -avx \
        -e "# OpsCrew: FXServer reads the Cfx\.re license key from the vault at each start; keep these lines\.[[:space:]]*" \
        -e "sv_licenseKey \"from-vault\"[[:space:]]*" \
        -e "exec /run/opscrew-fivem/license\.cfg[[:space:]]*" \
        -- "$server_cfg" >"$kept"
      [ "$?" -le 1 ]
    } &&
    printf '%s\n%s\n%s\n' "$note" "$placeholder" "$exec_line" >>"$kept" &&
    cat -- "$kept" >"$server_cfg"
  then
    log "server.cfg now reads the license key from the vault's file at each start"
  else
    log "couldn't add the license key's lines to $server_cfg; FXServer starts without the vault's key"
  fi
  if [ -n "$kept" ]; then rm -f -- "$kept"; fi
fi

# The key's file, from the vault's variable; a key from an earlier start never outlives it.
rm -f -- "$key_file"
case $key in
  "")
    log "the vault holds no Cfx.re license key (FIVEM_LICENSE_KEY): set the template's license-key secret; FXServer won't start without it"
    ;;
  *[!$alnum._-]*)
    log "the Cfx.re license key in the vault holds a character other than letters, digits, '.', '_' or '-', so it isn't handed to FXServer: check the key on the Cfx.re portal"
    ;;
  *)
    if (
      umask 077
      mkdir -p -- "$key_dir" &&
        chmod -- 0700 "$key_dir" &&
        tmp=$(mktemp "$key_dir/.license.XXXXXX") &&
        printf 'sv_licenseKey "%s"\n' "$key" >"$tmp" &&
        chmod -- 0600 "$tmp" &&
        chown -- "$owner" "$tmp" "$key_dir" &&
        mv -f -- "$tmp" "$key_file"
    ); then
      :
    else
      rm -f -- "$key_dir"/.license.* 2>/dev/null
      log "couldn't write the license key's file in /run/opscrew-fivem; FXServer starts without the vault's key"
    fi
    ;;
esac
unset key

exec "$next"
