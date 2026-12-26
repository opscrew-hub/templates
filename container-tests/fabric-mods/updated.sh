#!/bin/sh
# GameSrv writes this file: the mod install script for minecraft-fabric, from opscrew/game/minecraft-fabric/mods.yaml.
# The game's container runs it at every start of the game, before the server starts,
# as the game's user. Change the mods in GameSrv, which writes this file again with mods.yaml.
# mods.yaml SHA-256: ebc012e401c3af7f2c4652b02cacab2197d4f2b611358687a1169e6302b72e58
set -eu
umask 022

DATA=/data
MODS_SHA256='ebc012e401c3af7f2c4652b02cacab2197d4f2b611358687a1169e6302b72e58'

# What a run stopped mid-way left behind (a stop's SIGKILL skips its cleanup). This script is
# their only writer and runs once at a time; a link among them goes, never what it points to.
rm -rf "$DATA"/.opscrew-mods.?????? "$DATA"/.opscrew-record.?????? 2>/dev/null || :

# Writes the lines $2... to GameSrv's record $1 in $DATA: into a temporary file renamed into
# place, so a link there is replaced, never written through. False when it couldn't.
record() {
  rec=$1; shift
  rec_tmp=$(mktemp "$DATA/.opscrew-record.XXXXXX") || return 1
  if printf '%s\n' "$@" > "$rec_tmp" && place "$rec" "$rec_tmp"; then return 0; fi
  rm -f "$rec_tmp"
  return 1
}

# Renames the file $2, on $DATA's own file system, into place as GameSrv's record $1.
place() {
  if [ -d "$DATA/$1" ] && [ ! -L "$DATA/$1" ]; then return 1; fi
  chmod 644 "$2" && { [ ! -L "$DATA/$1" ] || rm -f "$DATA/$1"; } && mv -f "$2" "$DATA/$1"
}

# Stops the script with the reason $1, recorded with this list's hash, on one line of at most
# 300 characters.
fail() {
  FAILED=1
  printf 'GameSrv mods: %s\n' "$1" >&2
  reason=$(printf '%s' "$1" | LC_ALL=C tr '[:cntrl:]' '[ *]' | LC_ALL=C cut -c 1-300)
  record .opscrew-mods-failed "$MODS_SHA256" "$reason" \
    || printf 'GameSrv mods: %s\n' "couldn't write the record $DATA/.opscrew-mods-failed." >&2
  exit 1
}

# On any exit: removes the temporary folder, and records a step that stopped the script with
# the status $1 outside fail (a full disk, a folder it couldn't make), so the stop has a reason.
on_exit() {
  [ -z "$TMP" ] || rm -rf "$TMP"
  if [ "$1" -ne 0 ] && [ -z "$FAILED" ]; then
    record .opscrew-mods-failed "$MODS_SHA256" "a step stopped with exit status $1; see the container's log." || :
  fi
}
FAILED=''
TMP=''
trap 'on_exit $?' EXIT
# A container stopped while the script runs isn't a failure of the list: no record.
trap 'FAILED=1; exit 1' INT TERM

# True when nothing on the way from $DATA to the path $1 is a symbolic link or a file: each
# folder on the way that is there is a real folder.
no_links_on_way() {
  rest=$1
  here=$DATA
  while :; do
    case "$rest" in
      */*) part=${rest%%/*}; rest=${rest#*/} ;;
      *) return 0 ;;
    esac
    here="$here/$part"
    if [ -L "$here" ]; then return 1; fi
    if [ -e "$here" ] && [ ! -d "$here" ]; then return 1; fi
  done
}

command -v curl >/dev/null 2>&1 || fail "curl is missing from the image, so no mod can be downloaded."

TMP=$(mktemp -d "$DATA/.opscrew-mods.XXXXXX") || fail "couldn't make a temporary folder in $DATA."

# Whether the address $2 is on the source $1's own download hosts.
on_source_host() {
  case "$1 $2" in
    'metamod https://mms.alliedmods.net/'* | 'modrinth https://cdn.modrinth.com/'* | 'curseforge https://edge.forgecdn.net/'* | 'curseforge https://mediafilez.forgecdn.net/'* | 'hangar https://hangarcdn.papermc.io/'* | 'umod https://assets.umod.org/'* | 'thunderstore https://ccdn.thunderstore.io/'* | 'github https://github.com/'* | 'github https://release-assets.githubusercontent.com/'* | 'fabric https://meta.fabricmc.net/'*) return 0 ;;
  esac
  return 1
}

# Downloads the address $2 from the source $1 into $3, over https only. It follows at most 3
# redirects itself, and asks for each address only once it is on the source's own hosts.
download() {
  url=$2
  hops=0
  while :; do
    on_source_host "$1" "$url" \
      || fail "$2 redirects to $url, which isn't one of $1's own download hosts, so the file was refused."
    url=$(curl -q --proto '=https' --tlsv1.2 --fail --silent --show-error \
      --connect-timeout 20 --max-time 600 --max-filesize 1073741824 \
      --write-out '%{redirect_url}' --output "$3" "$url") || fail "couldn't download $2."
    [ -n "$url" ] || return 0
    hops=$((hops + 1))
    [ "$hops" -le 3 ] || fail "$2 redirects more than 3 times, so the file was refused."
  done
}

# Refuses the file $3 (shown as $4) unless the tool $1 gives it the hash $2, which $5 names
# (the hash pinned in mods.yaml when it is empty).
verify() {
  actual=$("$1" "$3" | cut -d " " -f 1)
  [ "$actual" = "$2" ] || fail "$4 doesn't match ${5:-the hash pinned in mods.yaml}, so it was refused."
}

# True when GameSrv's record of the paths it installed lists the path $1. The record is a file
# the game could write, so it is read as bytes, and it only ever lets the list's own paths be
# replaced: nothing is removed by it.
listed() {
  [ -f "$DATA/.opscrew-mods-installed" ] && [ ! -L "$DATA/.opscrew-mods-installed" ] || return 1
  LC_ALL=C grep -q -a -x -F -e "$1" "$DATA/.opscrew-mods-installed" && return 0
  [ $? -eq 1 ] || fail "couldn't read $DATA/.opscrew-mods-installed."
  return 1
}

# Refuses the path $1 under $DATA if anything is there that GameSrv's record of the paths it
# installed doesn't list: it isn't a mod GameSrv installed. A listed one is replaced, as after
# a rollback to an image whose list didn't know the version there.
free_path() {
  no_links_on_way "$1" || fail "$1 goes through a symbolic link or a file; mods install only into real folders under $DATA."
  if [ -e "$DATA/$1" ] || [ -L "$DATA/$1" ]; then
    listed "$1" || fail "$1 already exists and isn't a mod GameSrv installed; move it away, then try again."
  fi
}

# Removes the previous mod file at the path $1 under $DATA, if it is still a plain file there.
remove_file() {
  if ! no_links_on_way "$1"; then return 0; fi
  if [ -f "$DATA/$1" ] && [ ! -L "$DATA/$1" ]; then rm -f "$DATA/$1"; fi
}

# Moves the checked file $1 to the path $2 under $DATA, never through a symbolic link.
install_file() {
  no_links_on_way "$2" || fail "$2 goes through a symbolic link or a file; mods install only into real folders under $DATA."
  case "$2" in */*) mkdir -p "$DATA/${2%/*}" ;; esac
  if [ -L "$DATA/$2" ] || [ -d "$DATA/$2" ]; then fail "$2 isn't a plain file; GameSrv won't write over it."; fi
  mv -f "$1" "$DATA/$2"
}

# True when the path $1 under $DATA is a plain file, reached through no symbolic link, to which
# the tool $2 gives the pinned hash $3: the mod is already in place.
current_file() {
  no_links_on_way "$1" || return 1
  [ -f "$DATA/$1" ] && [ ! -L "$DATA/$1" ] || return 1
  [ "$("$2" "$DATA/$1" | cut -d " " -f 1)" = "$3" ]
}

# The start step: `mods.sh start` runs before the native image's own start, as the container's
# user. It downloads and checks the loader's pinned installer, kept in $DATA, and hands it to
# the image; it leaves /data/mods to this script, which the image runs again, with no
# arguments, as its PRE_START_SCRIPT; then it starts the image with the rest of its arguments.
IMAGE_START='/image/scripts/start'
PRE_START='/opt/gamesrv/mods.sh'
if [ "${1-}" = start ]; then
  shift
  INSTALLER='.opscrew-installer/fabric.jar'
  if ! current_file "$INSTALLER" sha256sum '7638dc69ef2cecb27d1cff1a1b0a6e2c3ced7ece0000d584039a3f4e1386123c'; then
    download fabric 'https://meta.fabricmc.net/v2/versions/loader/1.21.1/0.20.1/1.1.2/server/jar' "$TMP/installer"
    verify sha256sum '7638dc69ef2cecb27d1cff1a1b0a6e2c3ced7ece0000d584039a3f4e1386123c' "$TMP/installer" 'Fabric'\''s server launcher' 'the hash GameSrv pinned for it'
    install_file "$TMP/installer" "$INSTALLER"
  fi
  rm -rf "$TMP"
  trap - EXIT INT TERM
  unset MODRINTH_PROJECTS CURSEFORGE_FILES MODS MODS_FILE PLUGINS PLUGINS_FILE MODPACK MODPACK_PLATFORM MOD_PLATFORM GENERIC_PACK GENERIC_PACKS APPLY_EXTRA_FILES MODRINTH_MODPACK CF_SLUG CF_PAGE_URL REMOVE_OLD_MODS FABRIC_LAUNCHER_URL FORGE_INSTALLER_URL LOAD_ENV_FROM_GENERIC_PACK LOAD_ENV_FROM_FILE LOAD_ENV_FROM_ARCHIVE LOAD_ENV_FROM_ARCHIVE_ENTRY
  PRE_START_SCRIPT=$PRE_START
  export PRE_START_SCRIPT
  TYPE=FABRIC
  FABRIC_LAUNCHER="$DATA/$INSTALLER"
  export TYPE FABRIC_LAUNCHER
  exec "$IMAGE_START" "$@"
fi

# 1. Keep each mod already in place as pinned (a file by its hash, a package folder by its
#    .opscrew-sha256, each loader first, by its copy), and refuse to write over anything else
#    that isn't an earlier list's mod or a path GameSrv's record lists.
if current_file 'mods/lithium-fabric-0.15.4+mc1.21.1.jar' sha512sum '182064b00e6315e2255b857eaab8eb759e6b042ebd4cc8b855ff0d93f875a5a7188fac49f878d7b29d4ef7e6b6341190ad7f6f6f39f4a6d2c62003468b08e4c6'; then KEEP_1=1; else
  KEEP_1=''
  free_path 'mods/lithium-fabric-0.15.4+mc1.21.1.jar'
fi

# 2. Download every file, check its host and hash, and unpack each zip, before anything changes.
#    The loaders come first.
if [ -z "$KEEP_1" ]; then
  download modrinth 'https://cdn.modrinth.com/data/gvQqBUqZ/versions/N08Z8wog/lithium-fabric-0.15.4%2Bmc1.21.1.jar' "$TMP/1"
  verify sha512sum '182064b00e6315e2255b857eaab8eb759e6b042ebd4cc8b855ff0d93f875a5a7188fac49f878d7b29d4ef7e6b6341190ad7f6f6f39f4a6d2c62003468b08e4c6' "$TMP/1" 'mods/lithium-fabric-0.15.4+mc1.21.1.jar'
fi

# 3. Record every path GameSrv installs: those recorded before, less the ones removed below,
#    and this list's.
: > "$TMP/installed"
if [ -f "$DATA/.opscrew-mods-installed" ] && [ ! -L "$DATA/.opscrew-mods-installed" ]; then
  LC_ALL=C grep -a -v -x -F -e '' -e 'mods/lithium-fabric-0.15.3+mc1.21.1.jar' \
    "$DATA/.opscrew-mods-installed" > "$TMP/installed" || [ $? -eq 1 ] || fail "couldn't read $DATA/.opscrew-mods-installed."
fi
printf '%s\n' 'mods/lithium-fabric-0.15.4+mc1.21.1.jar' >> "$TMP/installed"
LC_ALL=C sort -u -o "$TMP/installed" "$TMP/installed"
place .opscrew-mods-installed "$TMP/installed" || fail "couldn't write the record $DATA/.opscrew-mods-installed."

# 4. Remove the earlier lists' mod files the list no longer has, and only those; then the
#    earlier versions' files of each loader it drops or replaces.
remove_file 'mods/lithium-fabric-0.15.3+mc1.21.1.jar'

# 5. Install the checked files, the loaders first, the pack last.
[ -n "$KEEP_1" ] || install_file "$TMP/1" 'mods/lithium-fabric-0.15.4+mc1.21.1.jar'

# 7. Record that this list is applied, and that a failure of this same list is over.
if [ -f "$DATA/.opscrew-mods-failed" ] && [ ! -L "$DATA/.opscrew-mods-failed" ]; then
  failed=$(LC_ALL=C head -c 64 "$DATA/.opscrew-mods-failed") || fail "couldn't read $DATA/.opscrew-mods-failed."
  if [ "$failed" = "$MODS_SHA256" ]; then rm -f "$DATA/.opscrew-mods-failed"; fi
fi
record .opscrew-mods-applied "$MODS_SHA256" || fail "couldn't write the record $DATA/.opscrew-mods-applied."
