# Contributing to the OpsCrew template catalog

Thank you for adding to the catalog. A template is data. It says which image to run, pinned by
digest, which settings and secret references it takes, and what it needs from its server. It never
runs anything by itself. OpsCrew turns it into a plan, and the user approves that plan's hash
before anything is deployed.

This guide covers:

- [Adding a template](#adding-a-template)
- [Pinning an image by its index digest](#pinning-an-image-by-its-index-digest)
- [Citing official sources](#citing-official-sources)
- [Blockers](#blockers)
- [Checking your template locally](#checking-your-template-locally)
- [What CI refuses](#what-ci-refuses)
- [Opening the pull request](#opening-the-pull-request)
- [What a maintainer checks](#what-a-maintainer-checks)
- [After the merge](#after-the-merge)

## Adding a template

You need Node.js 24 and pnpm (the version in `package.json`'s `packageManager`). Run
`pnpm install` once.

Each template lives in its own folder, named after its id:

```text
templates/<id>/
  template.yaml        # the template
  sample-inputs.yaml   # the inputs CI generates it with
  files/               # starter files, copied as text into the user's repository
    Dockerfile
    ...
  template.test.ts     # tests for what this template must keep doing
  containers.sh        # optional: the same in real containers, run by hand
```

The templates already here are worked examples. `templates/wordpress` is a good one to start from.
`templates/example-bot`, `example-game` and `azuracast` are `stage: example`: CI checks them, but
the dashboard never offers them.

### template.yaml

The fields and their rules are documented in the schema itself, as TSDoc in
[`schema/src/template.ts`](schema/src/template.ts). Read it before you write. In short:

- **Identity:** `id` (the folder's name), `name`, `summary` (one sentence), `category`, `stage`
  (`available`, or `example` for validation only), `upstream` (home page, source, SPDX licence)
  and `version` (the product's version the image carries). Optional: `releaseNotes` (an https://
  link to that version's official notes) and `upgradeNote` (one paragraph, at most 600 characters,
  on what an existing project must do to move to it).
- **Images:** `images.app` is required. It is the image the starter `Dockerfile` runs. Each image
  has a `repository` with its registry, the `tag` the digest was read from, and the `digest`.
- **Running:** `workdir`, `web` (port, health route and the options below), other public
  `ports`, `storage` (folders inside `workdir` kept across deploys), backing `services` (kind,
  memory, licence, `options`), `workers` (`stopGraceSeconds`, 5 to 600, when a job can need more
  than 30 seconds to finish at a stop), `resources` and an optional `releaseCommand`.
  - `web` also takes `maxBodyMb`, and from OpsCrew 0.2.18:
    - `single: true` when two copies must never run at once. The `workers` stop before the web
      container is replaced too, except on a Docker Swarm, which keeps no order between them.
      `opscrew retarget` then refuses to move the app while its server works: the owner
      takes `app.single` out for the move and puts it back afterwards.
    - `streaming: true` when the app's answers never end, such as a radio stream. OpsCrew then refuses
      a proxy, CDN or tunnel in front of it.
    - `probeRule: root` when the app's own paths can hold a name such as `.env`.
    - `healthTimeoutSeconds` when a start can take over a minute.
  - A service's `options`: `extensions` for PostgreSQL, and a `mode` (`cache` or `queue`), which
    Valkey, Redis and Dragonfly need.
  - An app without `web` passes when its container keeps running. When that isn't enough, give a
    `healthCheck`: a `command` that ends with 0 once the app is ready, and `startPeriodSeconds`
    when it needs longer than a minute. Only for the target `server`.
    - A game on LinuxGSM's image takes `kind: linuxgsm` instead, from OpsCrew 0.2.18: a deploy then
      waits until the game itself runs, for up to `installSeconds` while LinuxGSM installs it. An
      older OpsCrew checks only that the container keeps running. `pnpm games:generate` works out
      `installSeconds` from the overlay's `downloadGb`, what the first install downloads.
  - With PostgreSQL, the running app's login can't create or change a table, not even with
    `CREATE TABLE IF NOT EXISTS`. Migrate in a `releaseCommand`, which gets a login that can, and
    turn migrations at start off. Grant there whatever else the app needs.
    `scripts/postgres-release.test.ts` checks only that the command exists. Use the app's features
    in a real deploy, where they run with the smaller login.
  - Give a `releaseCommand` as one script by its full path, and let an `ENTRYPOINT` of your own run
    `sh …` and `/…` as they are: a Portainer stack passes the command inside `sh -c`.
- **Other containers:** `companions` lists the images that run as containers of their own beside
  the app, each with its memory and the app's variables it is given (`envFrom`). A port or a
  folder that belongs to one names its image (`image:`); without it, it is the app's.
  - **A companion that is a database** needs OpsCrew 0.2.18 for three things: `snapshot: stopped`
    on its folder, so a snapshot copies its files whole; its image under the template's `dependsOn`,
    so it is up before the release command; and `shmSizeMb` when it asks for more shared memory.
    In a Portainer OpsCrew can't stop it for a copy and leaves the folder out of snapshots, so say
    how to back it up. Never rename such an image in an update.
  - **A database in the app's own container** (Stalwart's RocksDB, AzuraCast's MariaDB) needs
    `snapshot: stopped` on its folder too, and the template says that the app pauses meanwhile. The
    app's only folder keeps its Docker volume whatever `snapshot` says, so an app already deployed
    can take the change.
  - A companion runs its image, with the arguments `command` gives (exec form) if any, and no
    health check or extra capabilities of its own. If the product needs more, keep the image out
    of `companions`: it stays a blocker (G6).
  - A companion starts with every Linux capability dropped, so an image that starts as root and
    switches to its own user (PostgreSQL's, for one) can't switch. `user` runs it as that user
    from the start: `uid:gid` in digits, never root, such as `999:999`. Create its kept folders
    in the starter `Dockerfile` with that owner, and give the template a `releaseCommand`
    (`"true"` when it has nothing to do). A new folder takes its owner from the image that mounts
    it first, and only a release command runs in the app's image before the companions start.
  - OpsCrew mounts every kept folder in the app's container too, at its place under `workdir`,
    and a companion's folder also at its `path` in that companion.
  - A companion gets only the variables of `envFrom` that the app has: an SMTP setting is
    left out when the member gives no SMTP server.
  - The app's web port is never one of its `ports` over TCP: it would reach the app past
    the edge. Only a setting with `opens`, which the member turns on, may open it.
- **Capabilities:** OpsCrew starts the app's container with every Linux capability dropped.
  `app.capAdd` adds some back, for an image that needs them, such as `[SETUID, SETGID]` for one
  that drops to its own user at start. It takes 1 to 8 of `CHOWN`, `SETUID`, `SETGID`,
  `DAC_OVERRIDE`, `NET_BIND_SERVICE`, `FOWNER`, `FSETID` and `KILL`, each once (never
  `SYS_ADMIN`, `NET_ADMIN` or `ALL`). Both targets keep it. Generation writes it into
  `opscrew/declared.yaml` for OpsCrew 0.2.15 and later; an older release's declared app has no
  such field, so the output for it leaves `app.capAdd` out and keeps a blocker (G8).
- **Inputs:** `settings` are plain values a member gives. Ask only for what the dashboard can't know:
  - `fill: domain` or `fill: url` takes the value from the app's domain, and `fill: mail-domain` the
    mail domain from a mail server's name (`example.com` from `mail.example.com`).
  - `fill: dashboard` is the OpsCrew dashboard's own https address, or with `module: gamesrv` that
    module's address there, which the dashboard gives and its form never asks for (your
    `sample-inputs.yaml` still gives one).
  - The dashboard's form starts from what it knows of the member, who may change it: `fill: email`,
    `name`, `first-name` or `last-name` for the app's first administrator, `fill: timezone`, and
    `fill: language` with `languages`, the app's own value for each language it has
    (`languages: { de: deu, en: eng }`; `de` is also for `de-AT`). Give a `default` for a member it
    doesn't know that of: for a language, one of those values.
  - `advanced: true` keeps a setting few members change behind "More settings". It needs a `default`,
    unless it isn't required.

  - `opens` turns a `boolean` setting with `default: false` into a switch for a public port that most
    members don't need: `port`, `protocol`, `purpose` and `image` as in `ports`, `about` for who needs
    it (one sentence, always shown), `risk` for what it risks (shown while it is on), and `connect` for
    what to enter in the program that connects. While it is off, the template generates what it would
    without it. Such a setting needs no `env` when the app has nothing to read. It may open the app's
    web port, for programs that can't go through the edge: say in `risk` that they connect without
    encryption.

  Leave out a setting nobody needs to change when the product's own default is right.
  `secrets` are references only: the variable's name and whether the member gives it (`user`),
  OpsCrew generates it (`generated`), or it holds the token of an agent of the project (`agent`, with `module` naming the dashboard
  module the token reaches), which the member's browser makes and registers. A `user` secret
  may add `optional: true` when the app works without it: the member may leave it empty, and the
  app deploys without the variable. A `generated` or `agent` secret is never optional. A template
  never holds a secret's value.
- **Mail:** `smtp` says whether the app needs SMTP and which variables it reads. A mail server
  says what it `provides` and what `mail` records it needs.
- **Lifecycle:** `targets` (`server`, `portainer`) and `actions`. Actions are the shared ones
  (`deploy`, `upgrade`, `rollback`, `logs`, `restore`, `destroy`) or `<extension id>.<action>`,
  which needs an `extensions.<extension id>` block in the same template. Leave out an action the
  product can't do safely. For example, WordPress has no `rollback`, because an upgrade changes
  its database in place.
  - **A Docker Swarm** is not a target of its own: a member's server or Portainer may be one. From
    OpsCrew 0.2.18 a `releaseCommand`, `dependsOn` and `healthTimeoutSeconds` work there. In a
    Portainer the release command needs a site GitHub can reach. Say so where the template relies on
    something that differs there:
    - **Public `ports`,** the app's or a companion's, open on the node that keeps the data. The member
      opens them in that node's firewall.
    - **Snapshots:** on a member's own Swarm they are taken by hand or on a schedule and `restore`
      works, `snapshot: stopped` included, but none is taken before a release and none is copied off
      the Swarm. In a Portainer there is only a schedule for the dumps of databases and caches among
      `services`: no folder of the app is copied, and `restore` doesn't work.
    - **Games:** a container runs, but OpsCrew refuses `kind: linuxgsm`, `runtime: linuxgsm` and the
      plan's game server agent (`gameServer.agent`).
- **Optional game controls:** a `category: game` template may declare `gameControls`
  (`schemaVersion: 1`) referencing version-pinned shared descriptors from
  `catalog/game-controls.yaml` with tightening-only overrides. See
  [`docs/game-controls.md`](docs/game-controls.md) for the version-pin workflow, minimum
  confirmation rules, RCON prerequisites, and the ReDoS-safe regex subset.
- **Player-count query:** a game verified to answer Steam's A2S queries says so in
  `extensions.gamesrv.query`, apart from its gameplay and RCON ports. It publishes no port, and a
  game no official source covers stays unknown. See
  [`docs/game-queries.md`](docs/game-queries.md).
- **Remote console:** every game is classified in `catalog/game-consoles.yaml`: its verified RCON
  protocol and private settings, or why there is none OpsCrew can use. A new game needs only an
  entry there. See [`docs/game-consoles.md`](docs/game-consoles.md).
- **Editable settings:** every Docker game template has an entry in `catalog/game-settings.yaml`: its
  settings files with their fields, or the reason it has none. It grants nothing. See
  [`docs/game-settings.md`](docs/game-settings.md).

### Starter files

Files under `files/` are copied as text into the user's repository. Without a `files/Dockerfile`,
generation writes one that runs `FROM {{image:app}}` in the template's `workdir`. Generation also
writes `opscrew/declared.yaml` from `template.yaml`: the declared app, in the shape of OpsCrew's
`declared.schema.json`. A template never has its own copy of it.

- A starter file names an image only as `{{image:<name>}}`, where `<name>` is a key under
  `images`. Generation replaces it with `<repository>@<digest>`.
- That is the only `{{` a starter file may hold.
- In a `Dockerfile`, every `FROM`, every `--from=` and every mount's `from=` names its image this
  way (or an earlier build stage). A plain `FROM nginx:latest` is refused.
- **Say how each kept folder is copied** (`storage[].snapshot`, OpsCrew 0.2.18), with the reason and
  its source beside it:
  - `stopped` when a database writes to it, unless the product documents that a copy taken while it
    runs is good. Everything that mounts the folder pauses during a snapshot. A Portainer can't stop
    it, so a template that is offered there too leaves the folder out of its snapshots; when a copy
    of the running app is still better than none, add `snapshotOnPortainer: live`.
  - `live` when no database writes to it: nothing pauses.
  - `none` when the app downloads or builds it again.
  - Without a value it is copied while the app runs, except an app's only folder on a member's own
    Docker Swarm, where the app stops.
  - `generate` needs the `target` of a template with a `stopped` folder.
- A template that keeps `storage` ends its root `Dockerfile` in its `workdir`: the last stage sets
  `WORKDIR <workdir>`. OpsCrew reads the app's folder from that `WORKDIR` and keeps `storage`
  relative to it.

### sample-inputs.yaml

The inputs CI generates your template with, as a member would give them:

```yaml
domain: blog.example.com
settings: {}
smtp:              # only for a template that takes SMTP
  host: smtp.example.com
  port: 587
  tls: starttls
  from: wordpress@example.com
```

Use `example.com` addresses only. The fields are documented in
[`schema/src/inputs.ts`](schema/src/inputs.ts).

### template.test.ts

Test what your template must keep doing: the pinned image in the generated `Dockerfile`, the
variables the app reads, the blockers it reports. `templates/wordpress/template.test.ts` shows how.

### containers.sh

Optional, for a release command or first start that only real containers can prove: stopped halfway,
run twice, beside other data. It needs Docker and bash on Linux, and nothing runs it by itself. Run
it when you change the image or those files:

```bash
bash templates/wordpress/containers.sh
```

`scripts/containers.sh` holds what these scripts share. At its end a script removes the containers,
networks, volume and image it made. The images it pulled and Docker's build cache stay.

## Pinning an image by its index digest

Every image is pinned by a `sha256` digest. For an image built for several architectures, use the
digest of its **index** (the list of per-architecture images), not one architecture's. Then the
same pin runs on amd64 and arm64 servers.

To read it:

```bash
docker buildx imagetools inspect docker.io/library/wordpress:7.1.5-php8.3-apache
```

The `Digest:` at the top is the index's. The `Manifests:` below list the platforms it covers.
Check that `linux/amd64` and `linux/arm64` are among them, and say in the template which ones the
index lists.

Without Docker, the registry's manifest API gives the same digest in its `Docker-Content-Digest`
header, for example
`https://registry-1.docker.io/v2/library/wordpress/manifests/7.1.5-php8.3-apache` with an
`Accept` header for an OCI image index. Cite that address in the template, as the templates here do.

## Citing official sources

Every fact in a template comes from an official source: the project's own documentation, its
source repository at a tag or commit, its release page, or the registry. Cite it inline, in a
comment beside the field it supports. The templates here list their sources at the top of
`template.yaml` with a short label, such as `[docs]`, and use the label next to each field. Say
the date you read them.

When a figure isn't in any official source (a memory size, for example), say that the figure is
the template's own judgement.

## Blockers

Generation reports **blockers**: what OpsCrew's deployment plan can't express for this template
yet. A blocker means "OpsCrew can't deploy this yet". It does not mean the template is invalid.
CI accepts a template with blockers, and `pnpm validate` lists them for each template.

| Code | What OpsCrew's plan can't do yet | When it appears |
|---|---|---|
| G3 | Publish a public port other than the web one, TCP or UDP | The template has `ports` |
| G4 | Keep more than one persistent folder per app | The template has more than one `storage` folder |
| G6 | Run a container from another image | An image other than `app` isn't built into the app's image |
| G8 | Give the app's container back a Linux capability | The template has `app.capAdd` |
| G9 | Run a bare-metal LinuxGSM game server on Linux (needs OpsCrew 0.2.16) | The template has `runtime: linuxgsm` |
| G10 | Run mailcow on a server of its own (needs OpsCrew 0.2.18) | The template has `runtime: mailcow` |
| G11 | Stop the old version before the new one starts (needs OpsCrew 0.2.18) | The template has `web.single` |

(`G1`, taking a declared app as design input, and `G7`, running an app without a web process, both shipped in OpsCrew `v0.2.14`.)

From OpsCrew 0.2.15, generation for that release writes the ports, the folders and the companions
into `opscrew/declared.yaml`. It then keeps a blocker only for what it can't write: a port (G3) or a
folder (G4) whose `image` is neither `app` nor one of `companions`, and an image that would run
as a container of its own without a `companions` entry (G6). It writes `app.capAdd` too, so G8
appears only for an older release. On a Portainer without a Docker Swarm the core opens no public
port, and `targets` doesn't tell the two apart, so a template with ports that lists `portainer` keeps
G3 for that target only: the blocker's `targets` says `portainer`, and the template deploys its ports
on a server.
`pnpm validate` lists the blockers without a core version, and checks the 0.2.15 output against
that release's schema too.

Write the template the product really needs. Don't bend it to avoid a blocker. If a small, safe
workaround exists, use it and explain it in a comment. For example, a starter config file can read
OpsCrew's standard database variables when the product expects other names.

## Checking your template locally

```bash
pnpm validate templates/<id>   # your template only
pnpm validate                  # the whole catalog, as CI runs it
pnpm typecheck
pnpm lint                      # pnpm format fixes what it can
pnpm test
```

`pnpm validate` prints each problem with its file. For each template it passes, it prints the hash
of the generated output and its blockers.

## What CI refuses

CI runs on every pull request. It runs the four commands above and refuses the change when:

- a template doesn't fit the schema;
- two templates share an id, or a folder isn't named after its template's id;
- an action is neither a shared one nor an action of an extension block in that template;
- an image isn't pinned by a `sha256` digest, or a starter file names an image another way;
- a template keeps `storage`, but its root `Dockerfile`'s last stage doesn't set `WORKDIR` to its
  `workdir`;
- a starter file is `opscrew/declared.yaml`;
- a service names a `version`: OpsCrew's service catalog chooses it;
- a file is too large: a `template.yaml` over 64 KB, a file over 256 KB, or more than 50 files in
  one template;
- any string looks like a secret (a private key, a token, an API key, a password assignment);
- a `gameControls` entry has an unknown descriptor id, mismatched `version` pin, loosened override,
  local descriptor shadowing `catalog/game-controls.yaml`, missing RCON prerequisite, insufficient
  confirmation for destructive/player-impact capabilities, or unsafe regex pattern (see
  [`docs/game-controls.md`](docs/game-controls.md));
- a `gamesrv` block's `query` or `queries` isn't `{ protocol: a2s, port }` (`port` may be left out)
  or `false`, or is on the wrong kind of template: `query` is for a Docker game, `queries` for
  `runtime: linuxgsm`; or an overlay's `queryPort.protocol` cites only LinuxGSM's pages (see
  [`docs/game-queries.md`](docs/game-queries.md));
- a game template's game isn't classified in `catalog/game-consoles.yaml`, a verified protocol there
  cites only LinuxGSM's pages, or a template has `game.rcon` for a game not verified to speak Source
  RCON (see [`docs/game-consoles.md`](docs/game-consoles.md));
- a game's entry there disagrees with OpsCrew's own list of games with RCON, which
  `pnpm rcon:sync` copies into `schema/src/core-rcon-games.ts`;
- a control over a game's players is missing or differs from OpsCrew's own table of them, which the
  same command copies into `schema/src/core-rcon-dialects.ts` (see
  [`docs/game-controls.md`](docs/game-controls.md#which-games-have-controls-over-players));
- a Docker game template has neither settings nor a reason in `catalog/game-settings.yaml`, or a
  file there has an unsafe path, two fields for one setting, a secret offered as a setting, or
  a format OpsCrew can't edit (see [`docs/game-settings.md`](docs/game-settings.md));
- generation fails with the sample inputs, or the generated `opscrew/declared.yaml` doesn't fit
  OpsCrew's `declared.schema.json` (copied into `scripts/__fixtures__/core/`).

CI uses no secrets. It runs the same way on a pull request from a fork.

## Opening the pull request

Open a pull request into `main` of `opscrew-hub/templates`. Its description gives:

- the product and its version, with a link to the official release;
- the supported targets, and the architectures the pinned index covers;
- the official sources you used, if they aren't all cited in the template;
- the output of `pnpm validate templates/<id>`;
- anything you weren't sure about.

`main` is protected. A pull request needs one maintainer's approval and a passing CI check before
it can merge.

## What a maintainer checks

CI checks the shape. A maintainer checks that the template is right and safe. Expect these
questions:

- **Sources.** Is every fact cited to an official page? Do the version and the targets match the
  pull request?
- **Digests.** Does each digest belong to the cited tag? Is it the index's digest, covering amd64
  and arm64?
- **Licences.** Does `upstream.licence` match the project's licence file at that version? Do the
  backing services name their licences?
- **Secrets.** Are secrets only references, under `secrets`? Is no credential a setting? Is no
  value or default secret-shaped?
- **Health route.** Is it a plain path, with no query? Does it answer 200 before the product's
  install has run and after it? When a release command installs the product, it may answer 200 only
  after it. Does it fail while the database is down? A route that always answers 200 hides a broken
  app. A route that redirects to an install page fails the first deploy.
- **No self-update drift.** The pin is the version that runs. The product's own updater is off,
  or it updates only what OpsCrew keeps. New versions come through a new pin, never through an
  update the product makes to itself.
- **Release notes on a new version.** When `version` changes, does `releaseNotes` point to that
  version's official notes? Does `upgradeNote` say what an existing project must do to move to it,
  or is it removed when nothing is needed?
- **Code owned by root.** The product's code stays owned by root and read-only to the app's user.
  Only the `storage` folders and other data are writable.
- **No open setup wizard.** No public install or setup page stays open for anyone to claim. It is
  done during deployment, or locked until the owner finishes it.
- **TLS never silently off.** TLS settings are explicit. "None" is a choice the member makes, never
  a fallback when something fails.
- **Examples stay neutral.** Sample inputs and comments use `example.com` addresses. They name no
  real person, private domain or private project.
- **Actions.** Is every action listed safe for this product? For example, `rollback` only when an
  older version runs on the newer data.

A maintainer may ask for changes. Answer each comment with a commit or a reply.

## After the merge

OpsCrew's dashboard reads the catalog's `main` regularly. A merged template appears in it after its
next refresh. A template with `stage: example` is checked but never offered.

**A template that needs an OpsCrew version npm doesn't have yet** never goes to `main`, because the
dashboard would offer it at once. A maintainer keeps it in a `release/<version>` branch, with its
pull request open. That branch is merged once `npm view opscrew@<version> version` prints the version
and the dashboard runs it.
