# Optional game controls (`gameControls`)

Game templates and LinuxGSM overlays may declare optional, versioned, typed controls aligned with
OpsCrew Core 091 and ADR 0043 (2026-12-17 amendment on individually granted typed controls).

A game-control descriptor is **declarative UI and capability metadata only**. It never carries
shell commands, scripts, URLs, or secrets. Every schema object is strict (`z.strictObject`), so
unknown executable or credential fields fail closed.

## Shared catalog: `catalog/game-controls.yaml`

Reusable control descriptors live in [`catalog/game-controls.yaml`](../catalog/game-controls.yaml)
with `schemaVersion: 1` and a `descriptors` list (up to 32 descriptors, unique by `id`).

Each descriptor declares:

- `id`: two lowercase kebab-case segments of 2–32 characters each, each starting with a letter,
  joined by a dot (`^[a-z][a-z0-9-]{1,31}\.[a-z][a-z0-9-]{1,31}$`, for example `players.kick` or
  `world.backup-now`).
- `version`: positive integer `1..999` (default `1`).
- `label`, `description`: plain-English UI text (no URLs, no shell/script syntax, no secrets).
- `inputs` *(optional)*: up to 16 typed inputs (`string`, `integer`, `number`, `boolean`, `enum`),
  each with a unique `key` (never credential-shaped).
- `requires`: allowlisted `capabilities` (non-empty), plus optional `runtimes` (`docker`,
  `linuxgsm`) and `console` modes (`attach`, `linuxgsm`, `rcon`).
- `confirmation`: `{ required, kind, prompt?, warnActivePlayers? }`, where `kind` is `"standard"`,
  `"player-impact"`, or `"destructive"`.

### Version-pin workflow and descriptor stability

Every template or overlay that enables a shared control **must pin its `version`**. Resolution
refuses any reference whose pinned `version` does not match the descriptor's current `version`.

> **Rule:** whenever you change an existing shared descriptor's `inputs`, bounds, `requires`, or
> `confirmation` in `catalog/game-controls.yaml`, you **must bump its `version`**. That forces
> every referencing template and overlay to be reviewed and updated explicitly instead of silently
> inheriting changed bounds or confirmation semantics.

### Capability-based minimum confirmation

`GameControlDescriptorSchema` enforces minimum confirmation levels on both shared and local
descriptors using the exhaustive, frozen `CAPABILITY_MIN_CONFIRMATION` map in
`schema/src/game-controls.ts` (every capability in `GAME_CONTROL_CAPABILITIES` must be classified
there):

- **`destructive`** (`confirmation.required: true` and `confirmation.kind: "destructive"`):
  `moderation` (fail-closed umbrella covering kick/ban), `moderation.ban`,
  `moderation.ban-permanent`.
- **`player-impact`** (`confirmation.required: true` and `confirmation.kind` of `"player-impact"`
  or `"destructive"`): `moderation.kick`, `stop`, `restart`, `game-update`, `world-backup`.
- **`standard`** (minimum `"standard"`, `required` may be `false` unless `warnActivePlayers: true`
  or `kind !== "standard"`): all remaining read-only or transport capabilities (`start`, `status`,
  `console`, `console-stream`, `rcon`, `rcon.source`, `rcon.bercon`, `roster`, `moderation.unban`,
  `query.a2s`).
- When a descriptor lists multiple capabilities, the strictest minimum confirmation wins.

## Using `gameControls` on templates (`template.yaml`)

Only `category: game` templates may declare `gameControls` (an illustrative example; the catalog's
own descriptors are the player moderation controls OpsCrew's agent runs over a game's RCON):

```yaml
gameControls:
  schemaVersion: 1
  controls:
    - id: players.kick
      version: 1
      label: Kick player from Example Game
```

- **Shared references (`controls`):** reference descriptors from `catalog/game-controls.yaml`
  (or template-local `descriptors`) by `id` and pinned `version`.
- **Tightening-only overrides:** a reference may override `label`, `description`, `confirmation`,
  and existing `inputs` keys, but may only **keep or tighten** bounds (`min`/`max`,
  `minLength`/`maxLength`, `values` subset, `required: false -> true`) and confirmation severity
  (`required`, `kind`, `warnActivePlayers`). Loosening a bound, replacing an existing `pattern`,
  changing an input's `type`, or weakening confirmation is refused.
- **No shadowing:** a template's local `descriptors` may not reuse an `id` already declared in
  `catalog/game-controls.yaml`.

## Using `gameControls` on LinuxGSM overlays (`overlays/games/<shortname>.yaml`)

A LinuxGSM overlay may declare an optional `gameControls` block with `schemaVersion: 1`,
`controls` (references to shared descriptors in `catalog/game-controls.yaml`), and `source`
citations (illustrative example):

```yaml
gameControls:
  schemaVersion: 1
  controls:
    - id: world.backup-now
      version: 1
  source: [guide]
```

`pnpm games:generate` resolves these references against `catalog/game-controls.yaml` fail-closed
before writing `gameControls` into the generated `templates/game-<shortname>/template.yaml`.

### RCON prerequisites on overlays and bare-metal LinuxGSM

Control prerequisites are checked against the template's declared `game` context
(`gameControlContextFor`):

- **`rconSupported` on a LinuxGSM overlay does not enable RCON controls.** `rconSupported: { value: true }`
  records that the upstream game supports RCON for GameSrv. Generated LinuxGSM Docker templates emit
  `game: { console: "linuxgsm" }`, and with the overlay's `rconCommands` a `game.rcon` with
  `commands: true`. That is for console commands and their answers alone (see
  [game-consoles.md](game-consoles.md#answers-from-a-linuxgsm-image)), so controls requiring `rcon`,
  `rcon.source`, or `rcon.bercon` are refused for those templates.
- **On bare metal (`runtime: linuxgsm`) RCON is each server's own**, set by `linuxgsm.console` and
  `linuxgsm.rconPort` (see [game-consoles.md](game-consoles.md)). Pass that server as the second
  argument, `gameControlContextFor(template, inputs.linuxgsm)`. RCON then counts with
  `console: "rcon"`, and for a game with controls over its players beside its usual console. Without
  a server the template alone has `hasRcon: false`, so its own `gameControls` can't list an RCON
  control.
- **Which moderation controls a game runs** is `controls` in `gameRconSupport()`'s answer
  ([below](#which-games-have-controls-over-players)).
- **They require only `rcon`.** That is the one capability OpsCrew's agent announces for them; the
  controls it runs are in its own list, by id and version. A descriptor that also required `roster` or
  `moderation.kick` would be refused on every server. The minimum confirmation of `moderation.*`
  therefore doesn't apply by itself: each descriptor states its own, and a test keeps it as strict.

## Which games have controls over players

`schema/src/core-rcon-dialects.ts` is a copy of OpsCrew's own table: each game's command set (its
`dialect`), the LinuxGSM games it is for, whether it works in Docker, and each control with exactly
the inputs and limits OpsCrew takes. `pnpm rcon:sync <commit> <release>` writes it, and it is never
edited by hand. Nothing else in the catalog's code names these games.

| Dialect | List | Kick | Ban for a time | Ban for good | List bans | Lift a ban | In Docker |
|---|---|---|---|---|---|---|---|
| `arma-reforger` | yes | yes | yes, up to 365 days | yes | yes, by page | yes | yes |
| `minecraft-java` | yes | yes | no | yes | yes, all at once | yes | yes |
| `cod4x` | yes | yes | yes, up to 30 days | yes | no | yes, by the id the ban gave | yes |
| `quake3`, `rtcw`, `quake2`, `quakeworld` | yes | yes | no | no | no | no | no |
| `enemy-territory` | yes | no | no | no | no | no | no |
| `rust` | yes | yes | no | yes | yes, all at once | yes | no |
| `source-engine` | yes | yes | yes, up to 365 days | yes | yes, all at once | yes | yes |
| `goldsrc` | yes | yes | yes, up to 365 days | yes | yes, all at once | yes | no |
| `battleye` | yes | yes | yes, up to 365 days | yes | yes, all at once | yes | yes |
| `sandstorm`, `factorio` | yes | yes | no | yes | yes, all at once | yes | yes |
| `squad`, `ark` | yes | yes | no | yes | no | no | yes |
| `cs2`, `zomboid` | yes | yes | no | no | no | no | yes |
| `conan`, `palworld`, `seven-days` | yes | yes | no | no | no | no | no |

Only Factorio and Project Zomboid act on a player by name. OpsCrew sends nothing when the name can't be
sent safely, or when it fits more than one player. Every other game, Arma 3 and DayZ too, acts by the
player's number on the server or by an id.

In a `source-engine` or `goldsrc` game a ban for good is saved to a file, and it lasts over a restart
only when the server's config loads that file: `exec banned_user.cfg` in a Source game, `exec banned.cfg`
in a GoldSrc one.

"In Docker" is what OpsCrew itself can do. Here only Minecraft's and Arma Reforger's Docker templates
set RCON up for controls. LinuxGSM's Docker templates use RCON for console commands alone
([game-consoles.md](game-consoles.md#answers-from-a-linuxgsm-image)), so the other games have their
controls only on a server without Docker.

None of them has been tried with real players yet: see [live-checks.md](live-checks.md).

A shared descriptor has the core's name for the control, such as `players.kick`. Where a game's inputs
differ, a second descriptor adds what its ids look like after a hyphen: `players.kick-uuid`,
`players.kick-slot`. A reader finds what a control does from the part before the hyphen. When OpsCrew
adds a game:

1. Run `pnpm rcon:sync` with the new commit.
2. If it names a control whose inputs no descriptor has, add that descriptor to
   `catalog/game-controls.yaml` with the inputs it prints, and run it again.
3. Give the game its row in the table above and in [live-checks.md](live-checks.md).
4. For a Docker template of the game with `game.console: rcon`, set `game.rcon.dialect` and list the
   controls under `gameControls`. `pnpm test` says which ones are missing.

A test compares each descriptor with the copy, so a missing or different one is noticed.

### What an existing project approves

- **A Minecraft project in Docker** gets `dialect: minecraft-java` and `protocol: source` under
  `game.rcon` in `opscrew/declared.yaml` when it moves to the template's newest release with OpsCrew 0.2.18.
  That allows nothing by itself: its owner approves the changed plan as with any update.
- **To allow controls over players**, its owner adds the ones they want to
  `gameServer.agent.controls` in `opscrew/plan.yaml`, each with its `id`, `version` and `handler` (the
  part of the id before the hyphen), approves that plan, and deploys. The deploy brings the agent's
  new script.
- **On bare metal** the agent also needs `world-backup` or `config-edit`, and the change needs a new
  host plan approved by its hash.

## ReDoS-safe regex pattern subset (`string` inputs)

A `string` input's optional `pattern` must satisfy all of the following:

- At most **256 characters**.
- Anchored with leading `^` and unescaped trailing `$`.
- Valid JavaScript `RegExp` with the `u` flag, both directly and wrapped as `^(?:<pattern>)$`.
- **No backreferences** (`\1`..`\9`, `\k<...>`).
- **No lookarounds** (`(?=`, `(?!`, `(?<=`, `(?<!`).
- **No inline regex modifiers** (`(?i:...)`, `(?im-s:...)`, `(?-i:...)`) — refused for
  cross-runtime compatibility across Node 22 LTS, Node 24, and browsers.
- **No adjacent quantifiers** (`a++`, `a**`, `a+*`).
- **No quantified groups containing any quantifier or alternation** — for example `(a+)+`,
  `(a|aa)*`, `(a?a?)+`, `(?:a?){1,128}`.
- **At most 3 branching choice points** (`*`, `+`, non-lazy `?`, `{n,}`, `{n,m}` with `m > n`, or
  `|`) across the whole pattern. More are fine when all are bounded and leave at most 10,000 ways to
  try, as in `^(?:A[0-9]{1,2}:[0-9]{1,10}|B[0-9]{1,10})$`.
- **Supported escapes and group headers:** well-formed Unicode code-point escapes (`\u{41}`),
  Unicode property escapes (`\p{L}`, `\P{L}`), non-capturing groups (`(?:...)`), and named capture
  groups (`(?<name>...)`) are supported without false positives.

### Slug pattern alternative

Because quantified groups containing a quantifier are rejected as nested, a classic segmented slug
regex like `^[a-z0-9]+(?:-[a-z0-9]+)*$` is refused. Use a flat character class combined with
`minLength` and `maxLength` instead:

```yaml
type: string
minLength: 1
maxLength: 64
pattern: "^[a-z0-9-]+$"
```
