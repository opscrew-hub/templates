# LinuxGSM release for the game templates

`pnpm games:generate` reads LinuxGSM's game list, `lgsm/data/serverlist.csv`, at this release tag:

Tag: `v26.6.0`

Released 2026-11-08; the latest release when checked on 2026-12-04
([releases](https://github.com/GameServerManagers/LinuxGSM/releases)). To move to a newer release,
change the tag above, check that each overlay's facts still hold at it, and run the generator. It
stops until every game in the new list is classified in `catalog/game-consoles.yaml` (see
[`docs/game-consoles.md`](../../docs/game-consoles.md)), and until every generated template has its
settings, or a reason for having none, in `catalog/game-settings.yaml` (see
[`docs/game-settings.md`](../../docs/game-settings.md)).

Each game gets a template only when it has an overlay here, `<shortname>.yaml`. The overlay gives
what LinuxGSM doesn't publish (ports with their protocols and purposes, memory and disk, the saves
folder, the editable configs, the terms the operator must accept, the secrets the member gives,
GameSrv's flags and, for a game that answers Steam's A2S queries, the UDP port the game agent asks
for the player count, `queryPort`, with its `protocol` once an official source confirms it (see
[`docs/game-queries.md`](../../docs/game-queries.md)); and the console commands that save the world and tell every
player a message, `saveCommand` and `broadcastCommand`, only where the game's or LinuxGSM's own
pages document them), each fact citing its sources. Its schema is
`scripts/games/overlay.ts`.

A game that needs a step of its own before it starts (FiveM's is meant to hand the server its
license key from the vault; whether FXServer reads the key's file there is still to be checked live,
see the template's notes) has it in `scripts/games/start-steps/<shortname>.sh`; the generator
copies it into that game's template, where it runs first and then hands over to the shared
entrypoint.

Every game template also runs OpsCrew's game agent as its worker `agent`: it reads the game's state,
build, player count, mod install records and console and posts them to GameSrv on the OpsCrew
dashboard. The agent is one file, `scripts/games/opscrew-game-agent.mjs`, a build vendored byte for
byte and pinned by its SHA-256 in `scripts/games/templates.test.ts`; a new build replaces the file
and its pin together. Each game's Dockerfile copies it, with the one Node.js binary it runs on from
the official Node.js image pinned by digest (`NODE_IMAGE` in `scripts/games/generate.ts`), into
`/opt/opscrew-game-agent/`, owned by root.

Every game template also gets a starter `gamesrv-mods.sh`, which installs nothing; GameSrv replaces
it when a member pins a mod. The Dockerfile copies it, owned by root, to `/opt/gamesrv/mods.sh`, and
the shared entrypoint runs it as the game's user at each start of the game, after LinuxGSM's install
(a failed install or a failed script stops the start).

LinuxGSM's image keeps its container running when its `start` fails, so the shared entrypoint ends
such a container (after about a minute, or 10 minutes when `start` hangs) and Compose starts it
again. So is a game that crashed within about 30 seconds of its start. A game that ran longer stays
as it is when it stops or crashes, and one stopped on purpose always does. While LinuxGSM installs,
updates or validates the game, nothing is ended. The entrypoint's own comment has the details.

A first install that was cut off runs again at the next start: the entrypoint keeps the mark
`/data/.opscrew-installing` from before LinuxGSM's `auto-install` until it succeeded. When LinuxGSM
moves, check that a second `auto-install` still keeps the files that are there (`install_config.sh`
copies a config only where there is none), and the three games the entrypoint does more for: FiveM's
`resources` folder and version file (`update_fivem.sh`), Bedrock's `allowlist.json` and
`permissions.json` (`update_mcb.sh`), and the jars of Minecraft and PaperMC (`update_mc.sh`,
`update_pmc.sh`). When an install keeps failing although the game is complete, its owner removes the
folder `/data/.opscrew-installing` to start the game as it is.

The shared entrypoint also writes the game's installed build to `/data/opscrew-build.txt` after each
update and at each start, for the game agent: Steam's build id, Minecraft's version, PaperMC's
version and build, or FiveM's artifact number, read where LinuxGSM keeps them at the release above.
When LinuxGSM moves, check those places again (`update_mc.sh`, `update_pmc.sh`, `update_fivem.sh` and
`core_steamcmd.sh`). Bedrock has no such file: LinuxGSM reads its build from the console's log.

The game's container starts as root with every capability dropped but the ones OpsCrew gives a
LinuxGSM image (`CHOWN`, `SETUID`, `SETGID`, `DAC_OVERRIDE`, `KILL`). The start steps and the
shared entrypoint rely on `CHOWN` and `DAC_OVERRIDE`: as root, they give files to the game's user,
and read and replace files that user owns under `/data`. A start step that also sets the mode of
what that user owns needs `FOWNER`: say why in the overlay's `fownerFor`, which adds it for that
game alone (FiveM and Project Zomboid). Check these when one of the scripts changes.

An overlay may also declare an optional `gameControls` block referencing version-pinned shared
descriptors from `catalog/game-controls.yaml` (with `source` citations). Note that
`rconSupported: { value: true }` on an overlay does not enable RCON-requiring controls because
generated LinuxGSM Docker templates emit `game: { console: "linuxgsm" }` without `game.rcon`. See
[`docs/game-controls.md`](../../docs/game-controls.md) for details.
