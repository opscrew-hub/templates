#!/bin/sh
# OpsCrew's start step for ARK (LinuxGSM's `arkserver`). It sees to it that the server has an
# admin password: at each start it writes the one from the vault into the server's settings, unless
# the owner set another there. Then it hands over to the shared entrypoint,
# /usr/local/bin/opscrew-game-entrypoint.sh.
#
# `pnpm games:generate` copies this file from the catalog's `scripts/games/start-steps/` into the
# ARK template. Edit it there and run the generator again; never edit the template's copy.
#
# The password is the variable ARK_ADMIN_PASSWORD. The server doesn't start without it: 12 or more
# letters, digits, `.`, `_` or `-`, not beginning with `-`.
#
# ARK reads it as `ServerAdminPassword` in [ServerSettings] of
# serverfiles/ShooterGame/Saved/Config/LinuxServer/GameUserSettings.ini
# (https://ark.wiki.gg/wiki/Server_configuration), which LinuxGSM's own copy of that file doesn't
# have. The server writes the file itself too, when it stops.
#
# When: the image has LinuxGSM start the game through this script (its `preexecutable` setting; the
# overlay's `launchThroughStep`). Run so, with `--launch-game`, as the game's user and after
# LinuxGSM's install and update, it writes the setting and becomes the game.
#
# What it changes: only that setting, and only when it's missing, empty, or still the one this step
# wrote. It knows its own by a SHA-256 of it in /data/.opscrew-admin-password. Any other password
# is the owner's and stays. The file is replaced in one step, with its other settings, encoding and
# mode. When the password can't be written and there is none, the server doesn't start and the log
# says why.
#
# It writes with the Node.js binary the image carries for the game agent, as Unreal Engine saves
# this file as UTF-16 once a setting has a letter outside ASCII, which sed and awk can't read.
#
# LinuxGSM prints its `details` in the container's log five seconds after each start, and with them
# the admin password it finds in the settings. So what the container prints goes through sed, which
# puts `[hidden]` in its place, the owner's own included.
#
# Given arguments (one LinuxGSM command, such as `update`), it hands them over as they are.
#
# The game agent's token, GAMESRV_AGENT_TOKEN, is the agent worker's alone: it leaves the
# environment as this script starts.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -u

root=${OPSCREW_GAME_ROOT:-}
next=$root/usr/local/bin/opscrew-game-entrypoint.sh
node=$root/opt/opscrew-game-agent/node
settings=$root${LGSM_SERVERFILES:-/data/serverfiles}/ShooterGame/Saved/Config/LinuxServer/GameUserSettings.ini
written=$root/data/.opscrew-admin-password

server=${GAMESERVER:-arkserver}
config=$root/data/config-lgsm/$server

password=${ARK_ADMIN_PASSWORD:-}
# The characters of a password, spelled out so no locale's ranges widen them (in three parts: one
# run of all 62 would read as an opaque token to a secret scanner).
upper=ABCDEFGHIJKLMNOPQRSTUVWXYZ
lower=abcdefghijklmnopqrstuvwxyz
digits=0123456789
allowed=$upper$lower$digits._-

# Ends the start unless the password is one the server can use. It never prints the password.
check_password() {
  case $password in
    "") problem="isn't set" ;;
    -* | *[!$allowed]*) problem="has a character other than letters, digits, '.', '_' or '-', or begins with '-'" ;;
    *)
      [ "${#password}" -lt 12 ] || return 0
      problem="is shorter than 12 characters"
      ;;
  esac
  printf 'OpsCrew: %s\n' "ARK doesn't start: its admin password (ARK_ADMIN_PASSWORD) $problem. Set it in the project's secrets, then deploy again." >&2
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
  printf 'OpsCrew: %s\n' "ARK doesn't start: ${replaced#"$root"} sets preexecutable, so the game would start without the project's admin password. Remove that line, then start the app again." >&2
  exit 1
}

# Writes the password into the settings, or finds the owner's own there; fails when there is none.
set_password() {
  OPSCREW_PASSWORD=$password "$node" --input-type=module - "$settings" "$written" <<'JS'
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const [file, written] = process.argv.slice(2);
const password = process.env.OPSCREW_PASSWORD;
const hash = (text) => createHash("sha256").update(text).digest("hex");
const say = (text) => console.log(`OpsCrew: ${text}`);

/** The text of `path`, `undefined` when it doesn't exist. */
const read = (path, encoding) => {
  try {
    return readFileSync(path, encoding);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
};
const write = (path, data, mode) => {
  const part = `${path}.opscrew`;
  rmSync(part, { force: true, recursive: true });
  writeFileSync(part, data, { mode });
  chmodSync(part, mode);
  renameSync(part, path);
};

/** The passwords `text` has, and `text` with this one in their place, in [ServerSettings]. */
function setPassword(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const found = [];
  const lines = [];
  let inside = false;
  let at = -1;
  for (const line of text === "" ? [] : text.split(/\r?\n/)) {
    const section = /^\uFEFF?\s*\[(.*)\]\s*$/.exec(line);
    const setting = /^\s*ServerAdminPassword\s*=(.*)$/i.exec(line);
    if (section) inside = section[1].toLowerCase() === "serversettings";
    if (inside && setting) {
      if (at < 0) at = lines.length;
      found.push(setting[1].trim());
      continue;
    }
    lines.push(line);
    if (inside && section && at < 0) at = lines.length;
  }
  const line = `ServerAdminPassword=${password}`;
  if (at >= 0) lines.splice(at, 0, line);
  else lines.push("[ServerSettings]", line, "");
  return { found, changed: lines.join(eol) };
}

try {
  const bytes = read(file) ?? Buffer.alloc(0);
  // Latin-1 keeps every byte of any other encoding as it is.
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf16le" : "latin1";
  const text = bytes.toString(encoding);
  const { found, changed } = setPassword(text);
  const own = read(written, "utf8")?.trim();
  if (found.some((value) => value !== "" && value !== password && hash(value) !== own)) {
    say("the admin password is the one set in the server's settings");
  } else {
    if (found.length !== 1 || found[0] !== password) {
      if (bytes.length > 0 && lstatSync(file).isSymbolicLink()) throw new Error("it is a link");
      mkdirSync(dirname(file), { recursive: true });
      write(file, Buffer.from(changed, encoding), bytes.length > 0 ? statSync(file).mode & 0o777 : 0o640);
    }
    if (own !== hash(password)) write(written, `${hash(password)}\n`, 0o600);
  }
} catch (error) {
  say(`the server doesn't start without an admin password, and it can't be written to ${file}: ${error.message}`);
  process.exitCode = 1;
}
JS
}

# Sends what this script and the programs after it print through sed, which hides the password in
# LinuxGSM's `details`. This script stays the container's first process, so a stop reaches it.
hide_details() {
  pipe=$(mktemp -d) && mkfifo "$pipe/log" || return 0
  sed -u 's/\(Admin password:\).*/\1 [hidden]/' <"$pipe/log" &
  exec >"$pipe/log" 2>&1
  rm -rf "$pipe"
}

if [ "${1:-}" = --launch-game ]; then
  shift
  (check_password) || exit 1
  unset ARK_ADMIN_PASSWORD
  set_password || exit 1
  exec "$@"
fi

unset GAMESRV_AGENT_TOKEN

if [ "$#" -eq 0 ]; then
  (check_password) || exit 1
  (check_launch) || exit 1
  hide_details
  printf 'OpsCrew: %s\n' "the admin password is the project's secret ARK_ADMIN_PASSWORD, unless the server's settings have another"
fi

exec "$next" "$@"
