#!/bin/sh
# OpsCrew's entrypoint for a LinuxGSM game server. Before the game server starts, it runs the
# game's own update once when OpsCrew's game agent asked for one, installs the game at its first
# start, runs the game's mod install script, starts a loop that keeps a liveness file fresh while
# the game runs and ends a container whose game never started, then starts the game through
# LinuxGSM's entrypoint.
#
# `pnpm games:generate` copies this file from the catalog's `scripts/games/` into every LinuxGSM
# game template. Edit it there and run the generator again; never edit a template's copy.
#
# The request (OpsCrew's game server agent guide, "The game's own update"): the file
# /opscrew-control/update-request holds one line, a request id and a newline. Its folder is
# read-only here and is mounted only when the server's agent may update the game. The agent
# writes the file atomically, after the world backup succeeded, then starts this container. No
# file means no update was asked for.
#
# At each start:
# - no file, or an id already applied: nothing is updated;
# - a new id: LinuxGSM's `update` runs once, through LinuxGSM's entrypoint (which prepares the
#   container and runs the command as the `linuxgsm` user). The id is then recorded as applied in
#   the game's data folder, even when the update failed, so a broken update doesn't run again at
#   every restart; a new request brings a new id;
# - an id that isn't 1 to 128 letters, digits, `.`, `_` or `-`, starting with a letter or a
#   digit, is ignored and logged. The file's text is never run, and only a checked id is printed.
# Then LinuxGSM's entrypoint replaces this script and starts the game with the container's
# arguments. LinuxGSM's own update at each start (`UPDATE_ON_START`) stays off.
#
# The mods: when it starts the game (no arguments), after the update request, it runs GameSrv's mod
# install script, /opt/gamesrv/mods.sh, which the image bakes in from the repository's
# gamesrv-mods.sh (owned by root, outside /data, so neither the game nor a mod can change it). The
# template's starter script installs nothing; GameSrv replaces it, in a pull request, when a member
# pins a mod.
# - First, when serverfiles is empty, LinuxGSM's `auto-install` runs, as FiveM's start step runs
#   it. A mod folder made before the install (serverfiles/plugins) would leave serverfiles
#   non-empty, and LinuxGSM's entrypoint installs the game only while it is empty. When the
#   install fails, the start stops (exit 1) and the script doesn't run; the next start (Compose
#   restarts the container) installs again. On FiveM, whose start step goes on after a failed
#   install, this is one more try before the start stops.
# - A mark, the folder /data/.opscrew-installing, is made before that install and removed once it
#   succeeded, with exit status 0 or with 3, LinuxGSM's "completed with warnings". A start that finds
#   it runs the install again, whatever serverfiles holds: the last one was cut off (a restart of the
#   server) or failed halfway. LinuxGSM's install then completes what is there: it copies a game's
#   config only where there is none, and Steam and the other downloads write only the game's own
#   files, so a file of the owner's stays. A game installed before this mark existed has none, and is
#   left as it is. An owner whose game is complete, though its install keeps failing, removes the
#   mark to start it as it is. Four games need more:
#   - FiveM: a resources folder that may be half there is set aside, because LinuxGSM keeps any it
#     finds, and the owner's files are copied back from it;
#   - Bedrock: LinuxGSM's install writes allowlist.json and permissions.json anew, so the ones there
#     are kept in /data/.opscrew-bedrock-lists over it, then put back;
#   - Minecraft and PaperMC: LinuxGSM doesn't notice when its copy of the server's jar breaks off on
#     a full disk, so the jar is tested before the install counts as finished. A server.properties
#     the full disk left empty is removed before the next install, which writes it again.
#   What a full disk can still break: LinuxGSM copies a game's config without checking it, for every
#   game. A half one counts as there, and so does an empty one of another game: no later install
#   writes it again, and the owner removes it.
# - An update request that waits while the mark is there needs no update of its own, because the
#   install fetches the latest build; its id is recorded once that install succeeded.
# - Then the script runs as the game's user, through the image's gosu, as LinuxGSM's own commands
#   run (LinuxGSM refuses root). It has ended before LinuxGSM's entrypoint changes that user.
# - When it fails, the start stops (exit 1): the game never starts without its pinned mods. The
#   reason is in the script's own output, and in /data/.opscrew-mods-failed for the game agent.
# Given arguments (one LinuxGSM command, such as `update`), it runs neither the install nor the
# script.
#
# The build file: OpsCrew's game agent runs in a container of its own, so this script writes the
# installed build, one short line, to /data/opscrew-build.txt: after an update request's update,
# before its id is recorded as applied (once the id is there, the file is up to date), and at each
# start of the game. It reads the build where LinuxGSM v26.6.0 itself does (its update_*.sh and
# core_steamcmd.sh): the `id` in the server jar's version.json for Minecraft, build.txt for PaperMC,
# LinuxGSM's own version file for FiveM, and Steam's app manifest for every other game. A game whose
# build none of them names (Minecraft Bedrock: LinuxGSM reads it from the console's log) has no such
# file. A build is 1 to 64 letters, digits, `.`, `_`, `+` or `-`, starting with a letter or a digit;
# anything else counts as unknown, and the file is removed rather than left with an old build. It is
# all done as the game's user, through gosu, so it reads and writes nothing the game couldn't. When
# that fails or takes over a minute, this script removes the file: a failure only leaves the build
# unknown, and never stops a start.
#
# The liveness file: OpsCrew's game agent runs in a container of its own and can't see the game's
# processes, so it tells a running game from a crashed one by the time /data/.opscrew-alive was
# last written. Before handing over, this script starts a loop in the background that every 30
# seconds runs the check LinuxGSM's own status uses (check_status.sh: whether the tmux server on
# LinuxGSM's socket for the game lists the game's session) and, when it does, writes the word
# `alive` to that file. Once the session is gone (the game stopped or crashed) the file is left as
# it is. Before the game's first start there is no socket yet, and nothing is written.
# - Each round (the check and the write) runs as the game's user, through the image's gosu as
#   LinuxGSM's own commands do: the socket is that user's, and the file gets no more rights than
#   the game has. The loop itself only waits, as this script's user: as it starts, LinuxGSM's
#   entrypoint moves the game's user to its home, /data, and sets its ids (usermod), which usermod
#   refuses while it sees a process of that user. So no such process runs between rounds, and
#   the first round comes after the first 30 seconds too.
# - It ends when LinuxGSM's entrypoint ends (it keeps this script's process), and goes with the
#   container, so it never keeps it up or delays a stop.
#
# A start that never became a game: LinuxGSM's entrypoint keeps the container running after its
# `start` failed (a file it couldn't download, for example), so Compose would see nothing to start
# again. The same loop ends such a container, with one line in its log and an exit code other than
# 0, and Compose starts it again:
# - about a minute after `start` ended, when the game isn't running. LinuxGSM's entrypoint then
#   follows the log files with `tail`, which is how the loop knows;
# - after 10 minutes when `start` is still busy. The time counts from the moment LinuxGSM's
#   entrypoint, done preparing the container, goes on as the game's user; the game is installed by
#   then.
# The loop looks every 30 seconds, and once it has seen the game run it never ends the container: a
# game that was stopped or crashed after that stays as it is. A game that crashed before the first
# look counts as one that never ran, so it is started again. One stopped on purpose that early
# doesn't: LinuxGSM's `stop` leaves the mark of the start and removes the one its monitor needs.
# Any tmux server of the game's user counts as the game here, because an owner's config, or a later
# LinuxGSM, may name the session or its socket differently.
#
# While LinuxGSM installs, updates or validates the game, by hand or at its start, no time counts,
# for 4 hours at most, as for an update request; about a minute counts from its end. The loop goes
# by the processes: LinuxGSM's lock files outlive a container that was killed.
#
# A stop of the container works at any moment as it does without this.
#
# The next try: the container keeps its files, so nothing installed is installed again. LinuxGSM
# takes a file it finds for a whole one, also when its download broke off, so after a failed start
# or an install that was cut off the files it downloads for itself are removed first and downloaded
# again. Tries start at least a minute apart, also after a failed install or mod install: a start
# that fails at once would otherwise run again every few seconds for as long as a download site is
# away.
#
# The container's log holds no password: what LinuxGSM's entrypoint prints as it starts the game goes
# through sed, which puts `[hidden]` in place of the value in a line of LinuxGSM's `details` that
# names a password (`Server password:`), and of a password among the start options it shows
# (`-password x`, `+rcon.password "x"`, `?ServerPassword=x`). LinuxGSM's entrypoint keeps this
# script's process, so a stop still reaches it. Without that pipe the game doesn't start.
#
# The game agent's token: the app's variables reach this container too, GAMESRV_AGENT_TOKEN
# among them, but the token is the agent worker's alone. It leaves the environment as this script
# starts, so LinuxGSM, the game and its mods never inherit it.
#
# RCON, for console commands whose answer comes back (the template's `game.rcon`): with OpsCrew's
# generated password in RCON_PASSWORD, this script turns RCON on in the game's settings before each
# start of the game, with that password, and changes nothing else there. OpsCrew's agent logs in with
# the same variable, so a password an owner set there is replaced. For the games whose settings are
# one `name=value` or `name "value"` a line (Minecraft, PaperMC, Project Zomboid, Counter-Strike 2 and
# FiveM), and for 7 Days to Die, whose console is Telnet and whose settings are XML.
# The variable then leaves the environment. Without it (OpsCrew before 0.2.18) the settings stay as
# they are, and so they do when it can't write them: the game starts, and its log says why commands
# get no answer.
# - FiveM's console is open to the internet, so without the variable the password this script wrote
#   earlier goes again. A comment over it marks it; a line of the owner's stays.
# - Counter-Strike 2's and FiveM's settings are never made here: LinuxGSM puts its default ones in
#   place only where there are none, at its install, or else as it starts the game.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -u

unset GAMESRV_AGENT_TOKEN

rcon_password=${RCON_PASSWORD:-}
unset RCON_PASSWORD

root=${OPSCREW_GAME_ROOT:-}
request=$root/opscrew-control/update-request
applied=$root/data/.opscrew-update-applied
linuxgsm=$root/app/entrypoint.sh
alive=$root/data/.opscrew-alive
build_file=$root/data/opscrew-build.txt
serverfiles=$root${LGSM_SERVERFILES:-/data/serverfiles}
mods=$root/opt/gamesrv/mods.sh
# There from before LinuxGSM's first install until it succeeded. FiveM's start step has the same.
installing=$root/data/.opscrew-installing
resources_aside=$root/data/.opscrew-fivem-resources
lists_aside=$root/data/.opscrew-bedrock-lists
# Written when a start failed: when that try began, in seconds. It goes with the container, and
# only this script's user can write in its folder.
failed=$root/var/opscrew-start-failed

# LinuxGSM's names (linuxgsm.sh): the game's tmux session is named after its game script, which
# the image names in GAMESERVER (such as `vhserver`), and its socket is `<session>-<id>`, with the
# id in `<session>.uid` in LinuxGSM's data folder, LGSM_DATADIR. The game's user is USER, whom
# LinuxGSM's entrypoint runs the game as.
session=${GAMESERVER:-}
data_dir=$root${LGSM_DATADIR:-/app/lgsm/data}
uid_file=$data_dir/$session.uid
game_user=${USER:-linuxgsm}
locks=$root/app/lgsm/lock
# LinuxGSM's commands that install, update or validate the game, long names and short (its
# core_getopt.sh), as their processes show them: `/bin/bash ./vhserver update`.
busy_command="[ /]$session (i|install|ai|auto-install|u|update|fu|force-update|ur|update-restart|v|validate)( |\$)"
config_dir=$root${LGSM_CONFIG:-/app/lgsm/config-lgsm}

# The characters of a request id, spelled out so no locale's ranges widen them (in three parts:
# one run of all 62 would read as an opaque token to a secret scanner).
upper=ABCDEFGHIJKLMNOPQRSTUVWXYZ
lower=abcdefghijklmnopqrstuvwxyz
digits=0123456789
alnum=$upper$lower$digits

log() {
  printf 'OpsCrew: %s\n' "$1"
}

# Whether $1 is a request id: ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$.
is_request_id() {
  case $1 in
    "" | [!$alnum]* | *[!$alnum._-]*) return 1 ;;
  esac
  [ "${#1}" -le 128 ]
}

# The first 256 bytes of the file $1 (an id is one short line); nothing when it can't be read.
# Read through $(...), which drops the trailing newline.
read_short() {
  head -c 256 -- "$1" 2>/dev/null || :
}

# Records $1 as the applied request: a temporary file renamed into place.
record() {
  tmp=
  if tmp=$(mktemp "$applied.XXXXXX") && printf '%s\n' "$1" >"$tmp" && mv -f -- "$tmp" "$applied"
  then
    return 0
  fi
  if [ -n "$tmp" ]; then rm -f -- "$tmp"; fi
  log "couldn't record the update request $1 as applied, so the next start runs the update again"
}

# Ends a try to start the game: the next one, in this container, sees when it began.
start_failed() {
  printf '%s\n' "$began" >"$failed"
  exit 1
}

# After a failed start or an install that was cut off: removes the files LinuxGSM downloads for
# itself, as the game's user (they are that user's).
if [ "$#" -eq 0 ] && { [ -f "$failed" ] || [ -e "$installing" ]; }; then
  gosu "$game_user" sh -c 'rm -rf -- "$1/tmp/"* "$1/config-default/config-lgsm/$2/_default.cfg"' \
    sh "$root/app/lgsm" "$session"
fi

# After a failed start: waits until a minute after that try began.
if [ "$#" -eq 0 ] && [ -f "$failed" ]; then
  left=$(($(read_short "$failed") + 60 - $(date +%s)))
  rm -f -- "$failed"
  if [ "$left" -gt 0 ] && [ "$left" -le 60 ]; then
    log "the last start failed; trying again in $left seconds"
    # In the background, so a stop of the container ends the wait at once.
    trap 'exit 143' TERM INT QUIT
    sleep "$left" &
    wait "$!"
    trap - TERM INT QUIT
  fi
fi
began=$(date +%s)

# Writes the installed build, run as the game's user with $1 the build file, $2 the game's LinuxGSM
# script, $3 its serverfiles, $4 LinuxGSM's data folder, $5 its config folder and $6 the letters and
# digits. Only regular files are read, so nothing a mod leaves there can make it wait.
write_build='file=$1 server=$2 files=$3 data=$4 config=$5 alnum=$6 build=
first_line() { if [ -f "$1" ]; then head -c 256 -- "$1" | head -n 1 | tr -d "\r"; fi; }
case $server in
  mcserver)
    jar=$files/minecraft_server.jar
    if [ -f "$jar" ]; then build=$(unzip -p "$jar" version.json | head -c 65536 | jq -r ".id // empty"); fi ;;
  pmcserver) build=$(first_line "$files/build.txt") ;;
  fivemserver) build=$(first_line "$data/$server-fivem-version") ;;
  *)
    settings=$config/$server/_default.cfg
    if [ -f "$settings" ]; then
      appid=$(sed -n "s/^appid=\"\([0-9][0-9]*\)\".*/\1/p" "$settings" | head -n 1)
      manifest=$files/steamapps/appmanifest_$appid.acf
      if [ -n "$appid" ] && [ -f "$manifest" ]; then
        build=$(sed -n "s/^[[:space:]]*\"buildid\"[[:space:]]*\"\([0-9][0-9]*\)\".*/\1/p" "$manifest" | head -n 1)
      fi
    fi ;;
esac
case $build in
  "" | [!$alnum]* | *[!$alnum._+-]*) build= ;;
esac
if [ -n "$build" ] && [ "${#build}" -le 64 ]; then
  rm -f -- "$file.new" && printf "%s\n" "$build" >"$file.new" && mv -f -- "$file.new" "$file"
else
  rm -f -- "$file"
fi'

note_build() {
  timeout 60 gosu "$game_user" sh -c "$write_build" sh "$build_file" "$session" "$serverfiles" \
    "$data_dir" "$config_dir" "$alnum" </dev/null >/dev/null 2>&1 || {
    rm -f -- "$build_file"
    log "couldn't write the game's installed build to its data folder, so GameSrv may not show it"
  }
}

# FiveM's base resources. LinuxGSM (update_fivem.sh) fetches them only where there is no resources
# folder, and writes its version file once they are complete. So a folder without that file may be
# half there, and is renamed to /data/.opscrew-fivem-resources.<number> before an install, each to a
# folder of its own. After an install that worked, what the new folder lacks is copied back from
# them, the newest first; one that holds a file that differs stays, as <number>-kept. After one that
# failed without a new folder, the newest goes back to its place. All as the game's user, whose files
# they are. FiveM's start step has the same functions.
resources_aside_all() {
  ls -d -- "$resources_aside".* 2>/dev/null | grep -x '.*\.[1-9][0-9]*' | sort -rV
}
set_resources_aside() {
  version=$data_dir/$session-fivem-version
  if [ ! -d "$serverfiles/resources" ]; then
    # One from an earlier install would make half a folder count as complete.
    if [ -e "$version" ]; then gosu "$game_user" rm -f -- "$version"; fi
    return
  fi
  if [ -e "$version" ]; then return 0; fi
  number=$(resources_aside_all | head -n 1)
  number=${number##*.}
  number=$((${number:-0} + 1))
  while [ -e "$resources_aside.$number-kept" ]; do number=$((number + 1)); done
  gosu "$game_user" mv -T -- "$serverfiles/resources" "$resources_aside.$number" && return 0
  log "couldn't set FiveM's half-unpacked resources folder aside, so LinuxGSM can't fetch it again yet"
  return 1
}
put_resources_back() {
  resources_aside_all | while read -r folder; do
    # What cp says isn't used, because its exit status for a file it left alone differs by version:
    # a folder goes only when the new one holds every file of it unchanged.
    gosu "$game_user" sh -c 'cp -an -- "$1/." "$2/" 2>/dev/null
if (cd -- "$1" && find . ! -type d -exec sh -c "for file; do cmp -s -- \"\$file\" \"\$0/\$file\" || exit 1; done" "$2" {} +)
then exec rm -rf -- "$1"; fi
mv -T -- "$1" "$1-kept"
exit 1' sh "$folder" "$serverfiles/resources" </dev/null ||
      log "a file in the resources folder from before the install differs from the new one, so that folder stays as $folder-kept: take what you need from it, then remove it"
  done
}
# Prints what the line about the failed install adds, when a folder is still set aside.
resources_after_failure() {
  newest=$(resources_aside_all | head -n 1)
  if [ -n "$newest" ] && [ ! -e "$serverfiles/resources" ]; then
    gosu "$game_user" mv -T -- "$newest" "$serverfiles/resources"
  fi
  left=$(resources_aside_all | tr '\n' ' ')
  if [ -n "$left" ]; then
    printf '%s' ". First copy back what you miss from FiveM's resources set aside earlier: $left"
  fi
}

# Bedrock's two lists, which LinuxGSM's install writes anew (its updates don't): kept in a folder
# over an install that runs again, as the game's user. A list goes back unless the one there is newer
# than that folder, so edited since; an empty one is LinuxGSM's or a full disk's, never kept.
set_lists_aside() {
  # From a try that was cut off.
  put_lists_back || return 1
  gosu "$game_user" sh -c 'rm -rf -- "$2.new" && mkdir -- "$2.new" || exit 1
for name in allowlist.json permissions.json; do
  if [ -s "$1/$name" ]; then cp -p -- "$1/$name" "$2.new/" || exit 1; fi
done
mv -T -- "$2.new" "$2"' sh "$serverfiles" "$lists_aside" && return 0
  log "couldn't keep a copy of allowlist.json and permissions.json, so LinuxGSM doesn't install over them yet"
  return 1
}
put_lists_back() {
  if [ ! -d "$lists_aside" ]; then return 0; fi
  gosu "$game_user" sh -c 'for name in allowlist.json permissions.json; do
  if [ ! -e "$2/$name" ] || cmp -s -- "$2/$name" "$1/$name"; then continue; fi
  if [ "$1/$name" -nt "$2" ]; then
    case $(tr -d "[:space:]" <"$1/$name") in
      "" | "[]") ;;
      *)
        echo "OpsCrew: kept $name as it was edited since the install began"
        continue ;;
    esac
  fi
  cp -p -- "$2/$name" "$1/$name.new" && mv -f -- "$1/$name.new" "$1/$name" || exit 1
  echo "OpsCrew: put $name back as it was before the install"
done
rm -rf -- "$2.old" && mv -T -- "$2" "$2.old" && rm -rf -- "$2.old"' sh "$serverfiles" "$lists_aside" && return 0
  log "couldn't put allowlist.json and permissions.json back from /data/.opscrew-bedrock-lists"
  return 1
}

# What to do before an install, for the games that need it: only FiveM at a first one.
before_install() {
  case $session${again:+ again} in
    fivemserver*) set_resources_aside ;;
    "mcbserver again") set_lists_aside ;;
    "mcserver again" | "pmcserver again")
      gosu "$game_user" sh -c 'if [ -f "$1" ] && [ ! -s "$1" ]; then rm -f -- "$1"; fi' \
        sh "$serverfiles/server.properties"
      ;;
  esac
}

# Whether the server's jar is whole, for the two games whose install doesn't tell.
jar_is_whole() {
  case $session in
    mcserver) jar=minecraft_server.jar ;;
    pmcserver) jar=paper.jar ;;
    *) return 0 ;;
  esac
  gosu "$game_user" unzip -tqq "$serverfiles/$jar" >/dev/null 2>&1 && return 0
  log "the server's $jar is missing or incomplete after LinuxGSM's install (is the disk full?)"
  return 1
}

# The comment that marks the line after it, FiveM's password, as this script's own.
own_line="# OpsCrew: the next line turns the remote console on. OpsCrew writes both at each start."

# Turns RCON on in the game's settings, with the password in RCON_PASSWORD. The lines go in as the
# game's user, whose file it is, through the environment, so no process list shows them.
turn_rcon_on() {
  if [ -z "$rcon_password" ]; then
    if [ "$session" = fivemserver ]; then turn_fivem_off; fi
    return 0
  fi
  case $session in
    mcserver | pmcserver)
      settings=$serverfiles/server.properties
      set -- enable-rcon=true rcon.port=25575 "rcon.password=$rcon_password"
      ;;
    pzserver)
      settings=$root/data/Zomboid/Server/$session.ini
      set -- RCONPort=27015 "RCONPassword=$rcon_password"
      ;;
    cs2server)
      # On the port the game starts with.
      settings=$serverfiles/game/csgo/cfg/$session.cfg
      settings_are_there || return 0
      set -- "rcon_password \"$rcon_password\""
      ;;
    fivemserver)
      # On the port players use, over UDP.
      settings=$serverfiles/server.cfg
      settings_are_there || return 0
      set -- "$own_line" "rcon_password \"$rcon_password\""
      ;;
    sdtdserver)
      turn_telnet_on
      return
      ;;
    *) return 0 ;;
  esac
  RCON_LINES=$(printf '%s\n' "$@") gosu "$game_user" sh -c 'file=$1 new=$1.opscrew
gone=$(printf "%s\n" "$RCON_LINES" | sed -e "s/[.]/[.]/g" -e "/^#/!s/[= ].*/[[:blank:]]*[=:[:blank:]]/" \
  -e "s/^/^[[:blank:]]*/")
[ ! -L "$file" ] && { [ -f "$file" ] || [ ! -e "$file" ]; } && mkdir -p -- "$(dirname -- "$file")" && rm -f -- "$new" || exit 1
if [ -f "$file" ]; then cp -p -- "$file" "$new"; else (umask 077 && : >"$new"); fi || exit 1
{
  if [ -f "$file" ]; then
    LC_ALL=C grep -avE "$gone" "$file"
    [ "$?" -le 1 ] || exit 1
  fi
  printf "%s\n" "$RCON_LINES"
} >"$new" && mv -f -- "$new" "$file"' sh "$settings" ||
    rcon_failed
}
rcon_failed() {
  log "couldn't turn RCON on in ${settings#"$root"}, so console commands don't reach the game until a start that can"
}

# For a game whose default settings LinuxGSM writes only where there are none.
settings_are_there() {
  if [ -e "$settings" ] || [ -L "$settings" ]; then return 0; fi
  log "there is no ${settings#"$root"} yet, so RCON is off and console commands don't reach the game: LinuxGSM writes the file as it starts the game, and the next start turns RCON on"
  return 1
}

# Takes the password this script wrote out of FiveM's settings, with the comment that marks it. Any
# other line that sets one stays, and the log says that it keeps the console open.
turn_fivem_off() {
  settings=$serverfiles/server.cfg
  if [ ! -f "$settings" ] || ! LC_ALL=C grep -aq "^[[:blank:]]*$own_line" "$settings"; then return 0; fi
  if ! OWN_LINE=$own_line gosu "$game_user" sh -c 'file=$1 new=$1.opscrew
[ ! -L "$file" ] && rm -f -- "$new" && cp -p -- "$file" "$new" || exit 1
LC_ALL=C awk "$2" "$file" >"$new" && mv -f -- "$new" "$file" && exit 0
rm -f -- "$new"
exit 1' sh "$settings" '
{
  ours = marked && /^[ \t]*rcon_password "[^"]*"[ \t\r]*$/
  line = $0
  sub(/^[ \t]*/, "", line)
  marked = index(line, ENVIRON["OWN_LINE"]) == 1
}
!ours && !marked'; then
    log "couldn't take OpsCrew's rcon_password out of ${settings#"$root"}, so FiveM's remote console stays open to the internet: remove that line, then start the app again"
  elif LC_ALL=C grep -aqE '^[[:blank:]]*(set[a-z]?[[:blank:]]+)?rcon_password[[:blank:]]+("[^"]|[^"[:blank:]])' "$settings"; then
    log "took what OpsCrew wrote for FiveM's remote console out of ${settings#"$root"}, but another line there still sets rcon_password, so the console stays open to the internet: remove that line, then start the app again"
  else
    log "turned FiveM's remote console off, because it isn't set up for this project any more"
  fi
}

# 7 Days to Die's remote console is Telnet, which listens beyond the container's own address only
# with a password. Its settings are XML: any of the three that are there go, and OpsCrew's go in
# before the closing tag. Comments stay as they are. A file that isn't whole, or that names one of the
# three in a way this doesn't read, stays as it is.
turn_telnet_on() {
  settings=$serverfiles/sdtdserver.xml
  case $rcon_password in
    *[!$alnum._-]*)
      rcon_failed
      return
      ;;
  esac
  RCON_LINES=$(printf '  <property name="%s" value="%s"/>\n' TelnetEnabled true TelnetPort 8081 \
    TelnetPassword "$rcon_password") gosu "$game_user" sh -c 'file=$1 new=$1.opscrew
[ ! -L "$file" ] && [ -f "$file" ] && rm -f -- "$new" && cp -p -- "$file" "$new" || exit 1
LC_ALL=C awk "$2" "$file" >"$new" && mv -f -- "$new" "$file" && exit 0
rm -f -- "$new"
exit 1' sh "$settings" '
{ text = text $0 "\n" }
END {
  blank = "[ \t\r\n]"
  value = "(\"[^\"]*\"|\047[^\047]*\047)"
  tag = "^<property(" blank "+[^ \t\r\n=>\"\047/]+" blank "*=" blank "*" value ")*"
  own = "telnet(enabled|port|password)"
  named = tag blank "+name" blank "*=" blank "*(\"" own "\"|\047" own "\047)"
  while (match(text, /<(!--|property[ \t\r\n]|\/ServerSettings[ \t\r\n]*>)/)) {
    before = substr(text, 1, RSTART - 1)
    out = out before
    rest = rest before
    text = substr(text, RSTART)
    if (text ~ /^<!--/) {
      size = index(text, "-->")
      if (!size) exit 1
      out = out substr(text, 1, size + 2)
      text = substr(text, size + 3)
    } else if (text ~ /^<\//) {
      if (!done) out = out ENVIRON["RCON_LINES"] "\n"
      done = 1
      out = out "</"
      text = substr(text, 3)
    } else {
      if (!match(text, tag blank "*/?>")) exit 1
      part = substr(text, 1, RLENGTH)
      text = substr(text, RLENGTH + 1)
      if (tolower(part) !~ named) {
        out = out part
        rest = rest part
        continue
      }
      if (part !~ /\/>$/) {
        if (!match(text, "^" blank "*</property" blank "*>")) exit 1
        text = substr(text, RLENGTH + 1)
      }
      # A line that had nothing else goes with it.
      if (out ~ /(^|\n)[ \t]*$/ && match(text, /^[ \t\r]*\n/)) {
        text = substr(text, RLENGTH + 1)
        sub(/[ \t]*$/, "", out)
      }
    }
  }
  if (!done || tolower(rest text) ~ own) exit 1
  ORS = ""
  print out text
}' || rcon_failed
}

# The id of an update request the install that runs again fulfils.
pending=
if [ -f "$request" ]; then
  id=$(read_short "$request")
  if ! is_request_id "$id"; then
    log "the update request doesn't hold a valid request id (1 to 128 letters, digits, '.', '_' or '-', starting with a letter or a digit), so it is ignored and the game starts without an update"
  elif [ -f "$applied" ] && [ "$id" = "$(read_short "$applied")" ]; then
    log "the update request $id was applied already"
  elif [ -e "$installing" ]; then
    log "the update request $id waits for the game's first install, which brings the latest build too"
    pending=$id
  else
    log "running LinuxGSM's update for the update request $id"
    # At most 4 hours: a hung SteamCMD (a Steam outage, a stuck login) must not keep the game down.
    timeout -s INT 4h /bin/bash "$linuxgsm" update
    status=$?
    if [ "$status" -eq 0 ]; then
      log "LinuxGSM's update finished"
    else
      log "LinuxGSM's update failed (exit status $status); the game starts with the build it has (on a fresh install, the start installs the latest build), and a new update request tries again"
    fi
    # Before the id is recorded: GameSrv compares the builds once it sees the new id.
    note_build
    record "$id"
  fi
fi

if [ "$#" -eq 0 ]; then
  again=
  if [ -e "$installing" ]; then again=1; fi
  if [ -n "$again" ] || [ -z "$(ls -A -- "$serverfiles" 2>/dev/null)" ]; then
    if [ -n "$again" ]; then
      log "the game's first install didn't finish, so LinuxGSM installs it again; your own files stay"
    else
      log "installing the game before its first start, so its mods go in after LinuxGSM's install"
      # A folder, because mkdir never follows a link that something in /data left there.
      mkdir -- "$installing" ||
        log "couldn't mark the install as started, so one that is cut off isn't run again"
    fi
    failure="the install couldn't start"
    if before_install; then
      /bin/bash "$linuxgsm" auto-install
      status=$?
      case $status in
        0 | 3) if jar_is_whole; then failure=; else failure="the install isn't complete"; fi ;;
        *) failure="LinuxGSM's install failed (exit status $status)" ;;
      esac
    fi
    if ! put_lists_back; then failure=${failure:-the install isn\'t complete}; fi
    if [ -n "$failure" ]; then
      log "$failure, so the game didn't start; the next start installs it again. If the game is complete already, remove the folder /data/.opscrew-installing to start it as it is$(resources_after_failure)"
      start_failed
    fi
    if [ -n "$again" ]; then put_resources_back; fi
    rm -rf -- "$installing"
  fi
  note_build
  # Recorded after the build is written, as after an update.
  if [ -n "$pending" ]; then record "$pending"; fi
  if ! gosu "$game_user" "$mods"; then
    log "the game didn't start because its mods didn't install (the mod install script's output above says why); it tries again at its next start"
    start_failed
  fi
  turn_rcon_on
fi

# One round of the liveness loop, run as the game's user with $1 the socket's id file, $2 the
# session and $3 the liveness file: LinuxGSM's check, then the write while the session runs. It
# fails only when there is no session.
check_alive='uid=$(cat -- "$1" 2>/dev/null) || exit 1
status=$(TERM=screen tmux -L "$2-$uid" list-sessions -F "#{session_name}" 2>/dev/null | grep -Ecx "^$2")
if [ "${status:-0}" = 0 ]; then exit 1; fi
printf "alive\n" >"$3"
exit 0'

# Whether the game was started in this try and then stopped on purpose, by LinuxGSM's own marks.
was_stopped() {
  [ ! -e "$locks/$session-monitoring.lock" ] || return 1
  [ "$(read_short "$locks/$session-last-started.lock")" -ge "$began" ]
}

# Whether LinuxGSM is installing, updating or validating the game, or SteamCMD runs.
is_busy() {
  pgrep -u "$game_user" -f "$busy_command" || pgrep -u "$game_user" steamcmd
}

# The loop, in the background while this process runs; after the exec below, LinuxGSM's
# entrypoint is this process. `seen` is set once the game ran; `waited` counts the rounds without
# it, `ended` those of them after LinuxGSM's `start` ended, and `busy` those that don't count
# because LinuxGSM is at work: 480 rounds, 4 hours.
game_pid=$$
seen= waited=0 ended=0 busy=0
if [ "$#" -gt 0 ]; then seen=1; fi
while sleep 30 && kill -0 "$game_pid" 2>/dev/null; do
  if gosu "$game_user" sh -c "$check_alive" sh "$uid_file" "$session" "$alive"; then
    seen=1
  elif [ -z "$seen" ] && { pgrep -u "$game_user" -x "tmux: server" || was_stopped; }; then
    seen=1
  fi
  if [ -n "$seen" ]; then continue; fi
  # LinuxGSM's part that runs as the game's user. Its end is the container's end.
  user_pid=$(pgrep -P "$game_pid" -f entrypoint-user.sh) || continue
  if [ "$busy" -lt 480 ] && is_busy; then
    busy=$((busy + 1)) ended=0
    continue
  fi
  waited=$((waited + 1))
  if pgrep -P "$user_pid" -x tail; then ended=$((ended + 1)); fi
  if [ "$ended" -ge 2 ]; then
    why="the game isn't running about a minute after LinuxGSM's start (its output above may say why)"
  elif [ "$waited" -ge 20 ]; then
    why="the game didn't start within 10 minutes"
  else
    continue
  fi
  log "$why, so this container ends and starts again" >&3
  printf '%s\n' "$began" >"$failed"
  # A hang-up, which LinuxGSM's entrypoint doesn't handle, so the container ends with 129. Its own
  # stop would end with 0, and a kill with 137, which OpsCrew's snapshots read as a game Docker
  # killed while it was writing. Sent as the game's user, because a server set up before the
  # template had the KILL capability doesn't let this one signal that user's processes.
  gosu "$game_user" sh -c 'kill -HUP "$1"' sh "$user_pid"
done 3>&1 </dev/null >/dev/null 2>&1 &

if [ "$#" -eq 0 ]; then
  if ! { pipe=$(mktemp -d) && mkfifo "$pipe/log"; }; then
    log "the game didn't start because the pipe that keeps passwords out of this log couldn't be made; it tries again at its next start"
    start_failed
  fi
  # `LC_ALL=C`: a value may have letters in another encoding.
  LC_ALL=C sed -u \
    -e 's/^\(\(\x1b\[[0-9;]*m\)*[a-z ]*password:\).*/\1 [hidden]/I' \
    -e 's/\([-+][a-z_.]*password[= ]\)\("[^"]*"\|[^ ]*\)/\1[hidden]/Ig' \
    -e 's/\(?[a-z_]*password=\)[^? "]*/\1[hidden]/Ig' <"$pipe/log" &
  exec >"$pipe/log" 2>&1
  rm -rf -- "$pipe"
fi

exec /bin/bash "$linuxgsm" "$@"
