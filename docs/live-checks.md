# Live checks still to run

What the catalog has built and tested, but nobody has tried for real yet. Run each one after the
OpsCrew release it needs, note the date and result here, and open an issue for what fails.

| What | Needs | Check | Result |
|---|---|---|---|
| Pterodactyl Panel (#47) | Two servers and two domain names | Deploy the Panel with OpsCrew and sign in; connect a Wings node as [the guide](pterodactyl.md) says; start and stop a test server; deploy again and confirm the servers and the key are still there. | Not run |
| A web app on Gitea and GitLab (#43) | OpsCrew 0.2.18, a Gitea and a GitLab account, a runner of your own | `opscrew publish`, then a deploy and an upgrade on each host. | Not run |
| A LinuxGSM game on Gitea and GitLab (#43) | OpsCrew 0.2.18, the same accounts and a server | The same, with the game's agent off. | Not run |
| A Docker game's agent on GitLab (#43) | OpsCrew 0.2.18, a GitLab account and a server | Deploy with the agent on, then read its status and restart the game from the dashboard. | Not run |
| Terraria with tModLoader (`game-tmodloader`) | An amd64 server | Deploy it and join with a tModLoader client; send a console command; change a setting; back up and restore; stop and start, and confirm the world is kept. Then add a mod by hand and join again. | Not run |
| RCON of a game without Docker (#42) | OpsCrew 0.2.18 and a server | For each game with `repliesConfirmed: false`: send a known and an unknown command over RCON and note what comes back, and with which id. Ten rest on other people's clients: Counter-Strike 2 (started with `-usercon`), ARK, Palworld, Project Zomboid, MORDHAU, Squad 44, Starbound, Avorion, HumanitZ and Operation: Harsh Doorstop. No source shows for certain which id Avorion's and Eco's answers carry: if it isn't the command's, every command ends as unknown. Also try one GoldSrc game, one of Quake's family, QuakeWorld, Xonotic, Rust, 7 Days to Die and Satisfactory (with a token made in the game). For Eco and Conan Exiles, also check that the game takes the settings OpsCrew writes. | Not run |
| BattlEye's RCon file for Arma 3 and DayZ (#42) | The same | Find where the running server reads `beserver_x64.cfg` from; `serverfiles/battleye` is only inferred. | Not run |
| A new RCON password (#42) | The same, one game with RCON on | Change it with `opscrew rotate`, then confirm that the old one is refused and the new one works. | Not run |
| Arma Reforger's moderation controls (#42) | The same, Arma Reforger and a second player | List, kick, ban for a time and for good, list the bans and lift one. | Not run |
