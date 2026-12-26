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
# is the owner's and stays; of several, the last one counts, as in the game. A file without the
# game's `Version` line gets it too, as ARK puts its own defaults in place of such a file. The file
# is replaced in one step, with its other settings, encoding and mode. When the password can't be
# written and there is none, the server doesn't start and the log says why.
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
// ARK puts its defaults in place of a file without this line, so of every setting in it.
const VERSION_SECTION = "/Script/ShooterGame.ShooterGameUserSettings";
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

/**
 * What ARK reads in `text`: `last`, the password that counts (of several, the last one; "" for
 * none), whether it is there `once`, and whether the game takes the file as its own (`versioned`).
 * `text` again with this password in place of any (`withPassword`), and with the version
 * (`withVersion`).
 */
function parse(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text === "" ? [] : text.split(/\r?\n/);
  const passwords = [];
  let section = "";
  let start = -1;
  let last = "";
  let versioned = false;
  lines.forEach((line, index) => {
    // The first line may begin with a byte order mark, UTF-8's as Latin-1 reads it. A name with
    // text after it, such as a comment, begins no section for ARK.
    const name = /^(?:\xEF\xBB\xBF)?\s*\[(.*)\]\s*$/.exec(line);
    if (name) section = name[1].toLowerCase();
    if (section === "serversettings") {
      if (name && start < 0) start = index + 1;
      const setting = /^\s*ServerAdminPassword\s*=(.*)$/i.exec(line);
      if (setting) {
        passwords.push(index);
        last = setting[1].trim();
      }
    }
    if (section === VERSION_SECTION.toLowerCase() && /^\s*Version\s*=/i.test(line)) versioned = true;
  });
  const setting = `ServerAdminPassword=${password}`;
  const withPassword = () => {
    const others = lines.filter((_, index) => !passwords.includes(index));
    const at = passwords[0] ?? start;
    if (at >= 0) others.splice(at, 0, setting);
    else others.push("[ServerSettings]", setting, "");
    return others;
  };
  const withVersion = (some) =>
    versioned ? some : [...some, `[${VERSION_SECTION}]`, "Version=5", ""];
  return {
    last,
    once: passwords.length === 1,
    versioned,
    withPassword: () => withVersion(withPassword()).join(eol),
    withVersion: () => withVersion(lines).join(eol),
  };
}

try {
  const bytes = read(file) ?? Buffer.alloc(0);
  // Latin-1 keeps every byte of any other encoding as it is.
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf16le" : "latin1";
  const { last, once, versioned, withPassword, withVersion } = parse(bytes.toString(encoding));
  const linked = bytes.length > 0 && lstatSync(file).isSymbolicLink();
  const mode = bytes.length > 0 ? statSync(file).mode & 0o777 : 0o640;
  const own = (read(written, "utf8") ?? "").split("\n").filter(Boolean);
  const mark = (hashes) => write(written, `${hashes.join("\n")}\n`, 0o600);
  if (last !== "" && last !== password && !own.includes(hash(last))) {
    if (!versioned && !linked) write(file, Buffer.from(withVersion(), encoding), mode);
    say("the admin password is the one set in the server's settings");
  } else {
    if (!once || last !== password || !versioned) {
      if (linked) throw new Error("it is a link");
      // The mark has the new password beside the old one first, so either is this step's if this
      // ends in between.
      mark([...new Set([hash(password), ...own])]);
      mkdirSync(dirname(file), { recursive: true });
      write(file, Buffer.from(withPassword(), encoding), mode);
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
  unset ARK_ADMIN_PASSWORD
  set_password || exit 1
  exec "$@"
fi

if [ "$#" -eq 0 ]; then
  (check_password) || exit 1
  (check_launch) || exit 1
  printf 'OpsCrew: %s\n' "the admin password is the project's secret ARK_ADMIN_PASSWORD, unless the server's settings have another"
fi

exec "$next" "$@"
