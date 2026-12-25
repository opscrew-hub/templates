# Remote consoles (`catalog/game-consoles.yaml`)

`catalog/game-consoles.yaml` says, for every game in LinuxGSM's list and every game template, how the
game takes console commands from outside: the RCON protocol it was verified to speak and where its
private settings are, or why OpsCrew can't use one. It is a file of its own because a reader with an
earlier schema refuses a new field in a template, but leaves other files alone.

## The four answers

| `status` | Meaning |
|---|---|
| `verified` | An official source shows that it speaks a protocol OpsCrew's agent speaks |
| `unsupported` | It has a remote console, in a protocol the agent doesn't speak |
| `none` | Its complete list of server settings, or its own statement, has no remote console |
| `unknown` | No official source settles it |

Each answer but `verified` has a `reason`, which people read in the dashboard. A verified one may have
a `reason` too, when there is something to know before using it.

The agent speaks two protocols: `source` (Valve's Source RCON, over TCP) and `bercon` (BattlEye's,
over UDP, from OpsCrew 0.2.18). A `dialect` is one game's own command set over a protocol.

## Profiles and games

A profile holds what games share. A game names its profile, and overrides only what is verified to
differ: the settings' `file`, `defaultPort`, `reason` and `source`.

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
  for LinuxGSM's first server of the game. BattlEye's is in BattlEye's own working directory.
- `repliesConfirmed` is whether the game is known to answer each command.
- `defaultPort` is the documented port. It is private and publishes nothing: only `ports` publishes
  a port, so never add RCON's there.
- `templates` gives the game of a template whose id isn't `game-<shortname>`.

## Verifying a game

- Cite the game's own page, its developer's code, or the protocol owner's page. LinuxGSM's files show
  where a setting is, never which protocol the game speaks. The schema refuses a verified game that
  cites nothing else.
- Never work a protocol out from a port, an engine's name or a similar game. Leave it `unknown`.
- When a page refuses automated reads, say in the source's `says` how it was read.

A new game that fits a profile needs only its entry. Moving to a new LinuxGSM release needs one for
every new game: `pnpm games:generate` stops with the names of the games that have none. That check
needs LinuxGSM's list from the network, so CI doesn't run it. Until a game is classified it gets no
RCON.

## What a new server can use

`gameRconSupport(consoles, template, { shortname, coreVersion })` says what a new server can do over
RCON, and why not more. It needs the protocol, the runtime and the agent to be verified:

| `use` | When |
|---|---|
| `console` | A Docker template that sets up RCON, for a verified game: commands go over RCON |
| `controls` | Arma Reforger on bare metal, from OpsCrew 0.2.18: approved controls go over RCON, and commands through the server's own console |
| `none` | Everything else, with the reason |

`recommended` is true only when the game's replies are confirmed too. Arma Reforger's aren't yet: its
support has not been checked on a live server. This is for new projects only. An existing project
keeps its console, and a template keeps its default, except bare metal's `console: "rcon"`: OpsCrew
0.2.18 no longer takes it, so generation refuses it from that version and says what to set instead.

## What generation writes

For Arma Reforger on bare metal, with the owner's private `linuxgsm.rconPort` beside the default
console, `generate()` returns from OpsCrew 0.2.18:

```yaml
gameAgent:
  rcon: { protocol: bercon, dialect: arma-reforger, port: 19999, passwordVar: RCON_PASSWORD }
```

It goes into the `gameServer.agent` the plan already has, which must also allow `world-backup` or
`config-edit`: OpsCrew refuses RCON without one of them. The password is only named there and in
`generatedSecrets`, so OpsCrew makes it. The port is never in `publicPorts`, and is refused when it is
also a public port or the query port. Without `rconPort` the output and its hash are what they were.
Below 0.2.18, Arma Reforger's `rconPort` is accepted and only recorded with the inputs: the output has
no `gameAgent.rcon`.
