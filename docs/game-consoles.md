# Remote consoles (`catalog/game-consoles.yaml`)

`catalog/game-consoles.yaml` says, for every game in LinuxGSM's list and every game template, how the
game takes console commands from outside: the RCON protocol it was verified to speak and where its
private settings are, or why OpsCrew can't use one. It is a file of its own because a reader with an
earlier schema refuses a new field in a template, but leaves other files alone.

## The four answers

| `status` | Meaning |
|---|---|
| `verified` | A source that isn't LinuxGSM shows that it speaks a protocol OpsCrew's agent speaks |
| `unsupported` | It has a remote console, in a protocol the agent doesn't speak |
| `none` | Its complete list of server settings, or its own statement, has no remote console |
| `unknown` | No official source settles it |

Each answer but `verified` has a `reason`, which people read in the dashboard. A verified one may have
a `reason` too, when there is something to know before using it.

In a container the agent speaks two protocols: `source` (Valve's Source RCON, over TCP) and `bercon`
(BattlEye's, over UDP, from OpsCrew 0.2.18). Without Docker it speaks those of the games on
[OpsCrew's own list](#opscrews-own-list) too, such as GoldSrc's, Quake's and Rust's. A `dialect` is
one game's own command set over a protocol, with the controls it runs over the game's players.
[Which games have one](game-controls.md#which-games-have-controls-over-players) comes from OpsCrew's
own table, never from this file.

## Profiles and games

A profile holds what games share. A game names its profile, and overrides only what is verified to
differ: the settings' `file`, `defaultPort`, `reason` and `source`. `hiddenAnswers` can be
on a verified profile, for all its games, or on a game, whose list stands in its place.

```yaml
profiles:
  source-engine:
    status: verified
    protocol: source
    repliesConfirmed: true
    settings:
      passwordName: rcon_password   # the setting's name, never its value
    source: [valve-rcon, valve-commands, lgsm-config]
games:
  css:
    profile: source-engine
    file: serverfiles/cstrike/cfg/cssserver.cfg
```

- `settings` names the file the game reads and its keys. The file is relative to LinuxGSM's folder, as
  for LinuxGSM's first server of the game, and it is the file OpsCrew writes. `inferred: true` says
  that a part of it rests on no source: the file's place, as with BattlEye's in its own working
  directory, or what `reason` names. A game that makes its console's token itself has no `settings`.
- `zeroId: true` says that the game's answers don't carry the command's id: they have 0, or the
  login's. OpsCrew's own list must say so too, or it can't read them; a test compares the two.
- `startOption` is what the game's start line needs for RCON and LinuxGSM's doesn't have.
- `tokenCommands` are the commands of the game's own console that make such a token and end them all.
- `repliesConfirmed` is whether the game is known to answer each command. It is `false` for a game
  whose protocol only a client made by someone else shows.
- `hiddenAnswers`, on a game, are the commands whose answer the console doesn't show, each by the
  words it starts with: one word, or several with one space between them, in lower case. A game that
  translates its commands lists each language's. Any game can have it, in Docker or not, also one
  without RCON. `gameConsoleOf(consoles, shortname)?.hiddenAnswers` gives it, and `consoleGameOf` the
  game of a template.
- `commandSeparator` is what stands between several commands on one line. Such a console takes words
  in double quotes too, where it separates nothing. A reader of `hiddenAnswers` splits a line there,
  takes the quotes off, and compares each command.
- `colorCodes: section` says that the game's answers can have Minecraft's colour codes: `§` and one
  character after it.
- `defaultPort` is the documented port. It is private and publishes nothing: only `ports` publishes
  a port, so never add RCON's there.
- `templates` gives the game of a template whose id isn't `game-<shortname>`.

## Verifying a game

- Cite the game's own page, its developer's code, or the protocol owner's page. A client made for the
  game will do too, with `repliesConfirmed: false` and a `reason` that says so. LinuxGSM's files show
  where a setting is, never which protocol the game speaks. The schema refuses a verified game that
  cites nothing else.
- Never work a protocol out from a port, an engine's name or a similar game. Leave it `unknown`.
- When a page refuses automated reads, say in the source's `says` how it was read.

A new game that fits a profile needs only its entry. Moving to a new LinuxGSM release needs one for
every new game: `pnpm games:generate` stops with the names of the games that have none. That check
needs LinuxGSM's list from the network, so CI doesn't run it. Until a game is classified it gets no
RCON.

## OpsCrew's own list

Without Docker, OpsCrew sets RCON up only for the games on its own list, which also says which files
it writes and why it leaves the others out. `schema/src/core-rcon-games.ts` is a copy of that list by
LinuxGSM shortname. A script writes it from one commit of
[opscrew-hub/opscrew](https://github.com/opscrew-hub/opscrew), and it is never edited by hand. The same
run copies the games with controls over players
([game-controls.md](game-controls.md#which-games-have-controls-over-players)):

```bash
pnpm rcon:sync <commit> <release>   # the 40-character commit, and the first release that has it
```

A game whose entry didn't change keeps the release it came with, so a longer list never offers a game
to an OpsCrew that can't set it up. A changed entry gets the new release: an older OpsCrew would set
the game up in another way than the copy says. When the list changes:

1. Run the script and read its difference.
2. Run `pnpm test`. `schema/src/core-rcon-games.test.ts` names each game whose entry here disagrees:
   its protocol, its settings' file and names, how it answers, or a game in neither list.
3. Correct those games in `catalog/game-consoles.yaml`, each with its source. A new protocol needs no
   change to the schema: `protocol` takes the ones the copy names.

## What a new server can use

`gameRconSupport(consoles, template, { shortname, coreVersion })` says what a new server can do over
RCON, and why not more. It needs the protocol, the runtime and the agent to be verified:

| `use` | When |
|---|---|
| `console` | Commands go over RCON: a Docker template that sets it up, for a verified game, or a game on OpsCrew's own list on bare metal, from OpsCrew 0.2.18 |
| `controls` | On bare metal from OpsCrew 0.2.18, a game with controls over its players that isn't on OpsCrew's own list, today Arma Reforger: approved controls go over RCON, and commands through the server's own console |
| `none` | Everything else, with the reason: on bare metal from 0.2.18, OpsCrew's own |

With either of the first two, `controls` lists what OpsCrew can do to the game's players; a game
without it has none.

`recommended` is true only when the game's replies are confirmed too. On bare metal its password must
also stay private: not when LinuxGSM passes it as a start parameter, when it is the game's admin
password too, or when the console answers on the port players use, as Call of Duty 4's does beside
its private one. Nor is RCON recommended when the
settings are `inferred`, when the game makes the token itself, or when its developer has deprecated
it. This is for new projects only. An existing project keeps its console.

## What generation writes

On bare metal, from OpsCrew 0.2.18, `generate()` returns RCON for the plan's agent. With
`linuxgsm.console: "rcon"` and `linuxgsm.rconPort`, for a game on OpsCrew's list:

```yaml
gameAgent:
  console: rcon
  rcon: { protocol: source, port: 25575, passwordVar: RCON_PASSWORD }
```

`declared.game` then has no `console`, because a declared one would replace the agent's. A game with
controls over its players gets its `dialect` too: a plan can allow them only beside it. Such a game
takes `linuxgsm.rconPort` beside the default console as well, for the controls alone:

```yaml
gameAgent:
  rcon: { protocol: bercon, dialect: arma-reforger, port: 19999, passwordVar: RCON_PASSWORD }
```

It goes into the `gameServer.agent` the plan already has, which must also allow `world-backup` or
`config-edit`: OpsCrew refuses RCON without one of them. The password is only named, and OpsCrew makes
it, so it is not in `generatedSecrets`. The port is refused when it is also a public port, or the
query port with RCON over UDP. Where the game answers RCON on TCP at its own port's number, as Source
games do, `rconPort` is that port, public for UDP alone. No public TCP port may then have the number of
any public UDP port, since nothing says which of those is the game's. A few games answer on the very
port players use: there `rconPort` is that public port. Without `rconPort` the output and its hash
are what they were. Below 0.2.18, `console: "rcon"` gives what it always did, and `rconPort` beside
the default console is accepted and only recorded with the inputs: the output has no
`gameAgent.rcon`.

In Docker, a template with `game.console: rcon` names the dialect in `game.rcon.dialect` when its game
has one there, and lists the controls under `gameControls`. The declared app gets it, with its
protocol, from OpsCrew 0.2.18; an older one gets what it always did.

## Answers from a LinuxGSM image

A Docker template on a LinuxGSM image keeps `game.console: linuxgsm`, which types a command into the
game's tmux session and gets no answer back. With `rcon.commands` the core sends it over the game's
RCON instead, and the reply has the game's answer (OpsCrew 0.2.18):

```yaml
game:
  console: linuxgsm
  rcon: { port: 25575, passwordVar: RCON_PASSWORD, commands: true }
```

- **From 0.2.18 only.** Below it the declared app has `console: linuxgsm` alone, as before. The owner of
  an existing project approves a new plan for it, so the template says so in `upgradeNote`.
- **The image must turn RCON on itself.** OpsCrew makes the password and puts it in `passwordVar`; a
  LinuxGSM image doesn't read it. The shared start script, `scripts/games/opscrew-game-entrypoint.sh`,
  writes it into the game's settings before each start. For another game, add its settings there, or a
  start step of its own.
- **A command fails while RCON does.** It is never typed into the session instead, so a game whose RCON
  may be off, or on much later than the game, keeps the session.
- **A game with another protocol** names it in `rcon.protocol`: `webrcon` (Rust), `telnet` (7 Days to
  Die) or `fivem`. Without it the game speaks Source RCON.
- **Palworld, Conan Exiles and HumanitZ need `zeroId: true`** too, because their answers don't carry the
  command's id: the generator sets it for the games OpsCrew's own list marks so, and `pnpm validate`
  refuses it for any other.
- **A game whose console takes its admin password,** as ARK and Palworld, names that secret's variable in
  `passwordVar`. The secret must be `generated`. The game's start step writes it at every start in place
  of one the owner set, so `upgradeNote` says so. OpsCrew's agent sends commands only with 24 to 128
  letters and digits, as OpsCrew makes them; with any other password the game starts, and its log says
  that commands don't reach it.
- **FiveM's console is open to the internet,** because the game has it on the port players use. It is
  the only one OpsCrew takes on a public port in Docker. The template always turns it on, and its summary
  and `upgradeNote` say so before anyone chooses it. The start script puts a comment over the password it
  writes, and a start without `RCON_PASSWORD` takes that line out again, never one of the owner's.
- **Counter-Strike 2's and FiveM's settings must be there first.** LinuxGSM puts its default ones in place
  only where there are none, so the start script never makes the file. At a first start LinuxGSM installs
  the game before that, so RCON is on at once. If someone removes the file later, RCON is off for one
  start, and the log says so.
- **The overlay asks for it** with `rconCommands: { port, source }`, and `protocol` or `passwordVar`
  where the game needs them. Prove it first in a container: a
  command, its answer, and a wrong password.
- It gives no controls over players: those need `console: rcon`.

What the templates' containers showed on 2026-12-27, with OpsCrew's own client:

| Game | RCON answers after the game's process starts | What was checked |
| --- | --- | --- |
| Minecraft (Java), PaperMC | 9 to 23 seconds | Known and unknown commands answered, a wrong password refused; after a restart with a new password, the earlier one refused |
| Project Zomboid | 52 to 75 seconds | The same |
| Counter-Strike 2 | 4 to 15 seconds | The same, on LinuxGSM's own start line, without `-usercon` |
| ARK: Survival Evolved | 178 to 452 seconds | The same as Minecraft. A command with nothing to say is answered with "Server received, But no response!!" |
| Palworld | 13 to 97 seconds | The same as Minecraft. Its answers carry packet id 0, so its template has `zeroId: true` |
| Rust | 27 to 219 seconds | The same as Minecraft, except that a command the game doesn't know gets no answer: it is reported as unknown after about 10 seconds |
| 7 Days to Die | 12 to 340 seconds | The same as Minecraft, except that only the first wrong login after a start is refused in words; later ones get no answer, and never get in |

FiveM needs a licence key of its owner, so nobody has checked it in a container yet
([live-checks.md](live-checks.md)). Valheim and Minecraft Bedrock have no RCON, so their templates keep
the session.
