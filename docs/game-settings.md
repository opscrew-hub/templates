# Editable game settings (`catalog/game-settings.yaml`)

`catalog/game-settings.yaml` says, for every Docker game template, which settings of the game may be
edited: the file each is in, its type, its limits and a name people understand. A game without such
settings has the reason instead. It is a file of its own because a reader with an earlier schema
refuses a new field in a template, but leaves other files alone.

Bare-metal LinuxGSM (`linuxgsm-game-server`) isn't in it: that template has no single game.

## It grants nothing

A description only helps an editor show a form and refuse a wrong value. Only the plan the owner
approves lets anybody read or change a setting. For a Docker game, the owner grants settings with
OpsCrew's command line:

```bash
npx opscrew game settings serverfiles/server.properties --allow max-players --allow motd
npx opscrew provision
```

The first command adds the settings to `opscrew/plan.yaml`, and needs OpsCrew's game server agent in
that plan (`gameServer.agent`). The second shows the plan to approve.
`opscrew game settings` comes with OpsCrew 0.2.18, which isn't released yet. Until then, nobody can
grant a setting this way.

Describing a game changes nothing in a project that a template generates.

## A game

```yaml
profiles:
  minecraft-java:
    format: properties
    requireStopped: true
    source: [paper-properties]
    fields:
      - { pointer: "/max-players", label: Player limit, type: integer, min: 1, max: 1000 }
      - { pointer: "/rcon.password", label: RCON password, type: string, secret: true }
templates:
  game-mc:
    root: /data
    configFields:
      - path: serverfiles/server.properties
        profile: minecraft-java
    source: [opscrew-agent, lgsm-image, mc-start]
  game-vh:
    reason: Valheim has no settings file. ...
    source: [lgsm-image, vh-start]
```

- `root` is the game's data folder in the container, one of the template's `storage` folders. Each
  `path` starts there. On a LinuxGSM image that is `/data`, so the game's own files are under
  `serverfiles/`, and a file in the game user's home is beside it, as Project Zomboid's
  `Zomboid/Server/pzserver.ini` is.
- A profile holds what one kind of file has, for every game with that file. A template gets all of its
  profile's fields; a game whose file differs needs a profile of its own.
- `format` is one that OpsCrew edits: `json`, `ini`, `properties`, `keyvalue`, `cvars`, `xml`, `yaml`,
  `armacfg`, `sii`, `toml`, `lua`, `unturned` or `miniyaml`.
- `requireStopped: true` is for a file the game writes back while it runs or as it stops. Such a file
  is changed only while the game is stopped. Any other change counts from the game's next start.
- `pointer` names one value: `/max-players`, or `/game/name` for a value inside an object or a section.
  OpsCrew's [guide](https://github.com/opscrew-hub/opscrew/blob/main/docs/guide/game-server-agent.md)
  has the form for each format.
- `type` is `string` (with `maxLength`, and `enum` when only some values count), `integer` or `number`
  (with `min` and `max`), or `boolean` (with `text` when the file doesn't write `true` and `false`).
- `secret: true` names a secret the file can hold, so that nobody shows or edits it. Never write a
  value.

## What is left out

- a port, an address, a password, a token, a path or a program;
- who may join or who is an admin, and which mods load;
- a setting that a variable of the template or a start parameter replaces, because a change in the
  file would do nothing. Rust's name stays: its file wins over the start parameters.

The schema refuses names like these, but it can't know every game's: the reviewer checks the rest.

A new format or field key is safe to add here: a program with an earlier version of this schema then
leaves all the settings out, and still reads the templates.

## Adding a game

1. Find the file the game reads in its container, from the image's own scripts.
2. Check which settings the image's variables and the start parameters set, and leave those out.
3. Use the profile of a game with the same file, or write one. Cite where the meaning and the limits
   come from; when no page gives a limit, choose a careful one and say so in the source.
4. Declare every secret the file can hold. No check finds one you leave out; `pnpm validate` only
   refuses a secret-looking name offered as a setting.
5. When there is nothing to describe, give a `reason` that says why and where the settings are.

`pnpm validate` fails for a Docker game template with neither, and `pnpm games:generate` stops.
