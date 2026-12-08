# LinuxGSM release for the game templates

`pnpm games:generate` reads LinuxGSM's game list, `lgsm/data/serverlist.csv`, at this release tag:

Tag: `v26.6.0`

Released 2026-11-08; the latest release when checked on 2026-12-04
([releases](https://github.com/GameServerManagers/LinuxGSM/releases)). To move to a newer release,
change the tag above, check that each overlay's facts still hold at it, and run the generator.

Each game gets a template only when it has an overlay here, `<shortname>.yaml`. The overlay gives
what LinuxGSM doesn't publish (ports with their protocols and purposes, memory and disk, the saves
folder, the editable configs, the terms the operator must accept, the secrets the member gives and
GameSrv's flags), each fact citing its sources. Its schema is `scripts/games/overlay.ts`.

A game that needs a step of its own before it starts (FiveM's is meant to hand the server its
license key from the vault; whether FXServer reads the key's file there is still to be checked live,
see the template's notes) has it in `scripts/games/start-steps/<shortname>.sh`; the generator copies it into that
game's template, where it runs first and then hands over to the shared entrypoint.
