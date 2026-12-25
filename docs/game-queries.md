# Player-count queries (`extensions.gamesrv.query`)

Many dedicated game servers answer a small read-only query with their player count, capacity and
map. From OpsCrew 0.2.18, the game server agent can ask it while it answers `status`, once the
approved plan names the protocol and the port (`gameServer.agent.query`). The catalog says which
games are verified to answer one, so a plan can propose it.

OpsCrew speaks one protocol, `a2s`: Steam's A2S.

## The fact

A template of one game (Docker) has it in its `gamesrv` block:

```yaml
extensions:
  gamesrv:
    query:
      protocol: a2s
      port: 28017
```

The LinuxGSM picker's template (`linuxgsm-game-server`) has one per game under `queries`, by
LinuxGSM shortname:

```yaml
extensions:
  gamesrv:
    queries:
      armar:
        protocol: a2s   # off, or on a port set per server: the owner gives it
      mc: false         # verified not to answer A2S
```

| Value | Meaning |
|---|---|
| `{ protocol: a2s, port }` | Verified to answer, on this UDP port by default |
| `{ protocol: a2s }` | Verified to answer, with no reliable default port: the owner must give one |
| `false` | Verified not to answer a protocol OpsCrew speaks |
| absent | Unknown |

- `port` is the port the game answers on: in its container with Docker, on the server natively.
- It is a fact of its own. Never work it out from the game's or RCON's port, by an offset or by its
  place in a list.
- Leave `port` out when a server may have the query off or on a port of its own, even if the game
  documents a default. Arma Reforger's `a2s.port` defaults to 17777 (read from a search extract of
  Bohemia's page), but only inside an `a2s` block, which the owner adds to the server's config. That
  a server without the block answers none is an inference.
- It publishes nothing. Only `ports` publishes a port, so never add one there just for this query.

The fact is inside `extensions` on purpose: earlier versions of this schema take any key there, and
would refuse the whole catalog over a new field elsewhere. A program that reads the block itself may
accept only the keys it knows, so check the ones you use before you add a key.

## Verifying a game

Cite the game's own page or Valve's. LinuxGSM's `querytype="protocol-valve"` is a hint, never
proof: leave the game unknown until another source says the server answers Steam's queries, and on
which port.

In an overlay (`overlays/games/<shortname>.yaml`), the fact is `queryPort` with its `protocol`:

```yaml
queryPort:
  port: 28017
  protocol: a2s
  source: [facepunch, devblog, steam-query, lgsm-ports]
```

- Without `protocol`, the port is only what this catalog's own game agent asks (`agent-query-port`),
  and the template has no `query`.
- `protocol` needs a source that isn't LinuxGSM's. The schema refuses it otherwise.
- `a2sQueryProtection: { value: false }` with such a source becomes `query: false`.

`pnpm games:generate` writes the template's `query`. The entries of `queries` in
`templates/linuxgsm-game-server/template.yaml` are the overlays' facts, and a test keeps them the
same. A game without an overlay, such as Arma Reforger, has its sources in that template.

## What generation writes

`generate()` returns `gameAgent: { query: { protocol, port } }` only when all of these hold:

- the game is verified;
- a port is known: the owner's `queryPort` input, else the default;
- `extensions.gamesrv.allowedActions` has `status`. Generation never adds it;
- the core version is 0.2.18 or later.

Otherwise the output has no such field, and its bytes and hash are what they were.

`gameAgent.query` goes into the `gameServer.agent` the plan already has. It isn't in
`opscrew/declared.yaml`: a declared agent replaces every grant of the plan's agent, and OpsCrew
takes none there for a Docker game.

The owner's `queryPort` is part of the recorded inputs, so generating again keeps it. It is refused
for a game that isn't verified. On bare metal, several servers share one address, so the default
port is used only when it is one of this server's own UDP `ports`; a second server with moved ports
gives its `queryPort`.

That `queryPort` must be this server's own. Generation sees one server at a time, so it can't tell
that a port belongs to another server on the same machine, whose player count would then show here.
A caller that knows the machine's other servers should refuse a port one of them uses.
