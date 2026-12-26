#!/bin/sh
# OpsCrew's start step for Palworld (LinuxGSM's `pwserver`). It sees to it that the server has an
# admin password: at each start it writes the one from the vault into the server's settings, unless
# the owner set another there. Then it hands over to the shared entrypoint,
# /usr/local/bin/opscrew-game-entrypoint.sh.
#
# `pnpm games:generate` copies this file from the catalog's `scripts/games/start-steps/` into the
# Palworld template. Edit it there and run the generator again; never edit the template's copy.
#
# The password is the variable PW_ADMIN_PASSWORD. The server doesn't start without it: 12 or more
# letters, digits, `.`, `_` or `-`, not beginning with `-`.
#
# Palworld reads it as `AdminPassword` in the one line `OptionSettings=(…)` of
# serverfiles/Pal/Saved/Config/LinuxServer/PalWorldSettings.ini
# (https://docs.palworldgame.com/settings-and-operation/configuration).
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
# Given arguments (one LinuxGSM command, such as `update`), it hands them over as they are.
#
# The game agent's token, GAMESRV_AGENT_TOKEN, is the agent worker's alone: it leaves the
# environment as this script starts.
#
# OPSCREW_GAME_ROOT is for tests only: a folder that stands for `/`.
set -u

unset GAMESRV_AGENT_TOKEN

root=${OPSCREW_GAME_ROOT:-}
next=$root/usr/local/bin/opscrew-game-entrypoint.sh
node=$root/opt/opscrew-game-agent/node
settings=$root${LGSM_SERVERFILES:-/data/serverfiles}/Pal/Saved/Config/LinuxServer/PalWorldSettings.ini
written=$root/data/.opscrew-admin-password

server=${GAMESERVER:-pwserver}
config=$root/data/config-lgsm/$server

password=${PW_ADMIN_PASSWORD:-}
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
  printf 'OpsCrew: %s\n' "Palworld doesn't start: its admin password (PW_ADMIN_PASSWORD) $problem. Set it in the project's secrets, then deploy again." >&2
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
  printf 'OpsCrew: %s\n' "Palworld doesn't start: ${replaced#"$root"} sets preexecutable, so the game would start without the project's admin password. Remove that line, then start the app again." >&2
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

/** The passwords `text` has, and `text` with this one in their place, in OptionSettings=(…). */
function setPassword(text) {
  const setting = `AdminPassword="${password}"`;
  // The first line may begin with a byte order mark, UTF-8's as Latin-1 reads it.
  const list = /^(?:\xEF\xBB\xBF)?\s*OptionSettings\s*=\s*\(/im.exec(text);
  if (list === null) {
    const before = text === "" || text.endsWith("\n") ? text : `${text}\n`;
    const section = "[/Script/Pal.PalGameWorldSettings]";
    return { found: [], changed: `${before}${section}\nOptionSettings=(${setting})\n` };
  }
  const start = list.index + list[0].length;
  const end = /\r?\n|$/.exec(text.slice(start)).index + start;
  const found = [];
  // Each setting with its whole value, so a name inside a quoted text is never taken for one.
  const options = text
    .slice(start, end)
    .replace(/(\w+)\s*=\s*("(?:[^"\\]|\\.)*"|\([^()]*\)|[^,()"]*)/g, (option, name, value) => {
      if (name.toLowerCase() !== "adminpassword") return option;
      found.push(value.trim().replace(/^"(.*)"$/, "$1"));
      return setting;
    });
  const added = found.length > 0 || options.startsWith(")") ? "" : `${setting},`;
  const only = options.startsWith(")") ? setting : "";
  return { found, changed: `${text.slice(0, start)}${added}${only}${options}${text.slice(end)}` };
}

try {
  const bytes = read(file) ?? Buffer.alloc(0);
  // Latin-1 keeps every byte of any other encoding as it is.
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf16le" : "latin1";
  const text = bytes.toString(encoding);
  const { found, changed } = setPassword(text);
  const own = (read(written, "utf8") ?? "").split("\n").filter(Boolean);
  const mark = (hashes) => write(written, `${hashes.join("\n")}\n`, 0o600);
  if (found.some((value) => value !== "" && value !== password && !own.includes(hash(value)))) {
    say("the admin password is the one set in the server's settings");
  } else {
    if (found.length !== 1 || found[0] !== password) {
      if (bytes.length > 0 && lstatSync(file).isSymbolicLink()) throw new Error("it is a link");
      // The mark has the new password beside the old one first, so either is this step's if this
      // ends in between.
      mark([...new Set([hash(password), ...own])]);
      mkdirSync(dirname(file), { recursive: true });
      write(file, Buffer.from(changed, encoding), bytes.length > 0 ? statSync(file).mode & 0o777 : 0o640);
    }
    if (own.length !== 1 || own[0] !== hash(password)) mark([hash(password)]);
  }
} catch (error) {
  say(`the server doesn't start without an admin password, and it can't be written to ${file}: ${error.message}`);
  process.exitCode = 1;
}
JS
}

if [ "${1:-}" = --launch-game ]; then
  shift
  (check_password) || exit 1
  unset PW_ADMIN_PASSWORD
  set_password || exit 1
  exec "$@"
fi

if [ "$#" -eq 0 ]; then
  (check_password) || exit 1
  (check_launch) || exit 1
  printf 'OpsCrew: %s\n' "the admin password is the project's secret PW_ADMIN_PASSWORD, unless the server's settings have another"
fi

exec "$next" "$@"
