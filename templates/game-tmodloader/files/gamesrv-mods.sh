#!/bin/sh
# GameSrv replaces this file: the mod install script for tmodloader. No mod is pinned yet, so it
# installs nothing and writes nothing. When a member pins a mod in GameSrv, GameSrv writes this
# file again, with opscrew/game/tmodloader/mods.yaml, in a pull request to this repository.
# The game's container runs it at every start of the game, before the server starts, as the
# game's user. Change the mods in GameSrv, not here.
exit 0
