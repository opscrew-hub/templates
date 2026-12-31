# OpsCrew templates

A public catalog of reviewed deployment templates for self-hosted products, and the shared schema
that checks them.

A template is data. It says which image to run, pinned by its digest, which settings and secret
references the product takes, and what it needs from its server: ports, storage, backing services,
memory and disk. Secrets appear only as the names of variables. Their values stay in the user's
own vault.

## How templates are used

The [OpsCrew](https://github.com/opscrew-hub/opscrew) dashboard and its modules read this catalog.
A member picks a template and gives a few inputs, such as a domain. OpsCrew then generates the
starter files and `opscrew/declared.yaml`, the declared app: what the template decides about the
app, which OpsCrew's design plans from.

A template never deploys anything by itself. It deploys only through OpsCrew's usual path: a plan,
policy checks, and the user's approval bound to that plan's SHA-256 hash.

## The templates

| Template | Product | Category | Stage |
|---|---|---|---|
| [`stalwart`](templates/stalwart) | Stalwart, a mail and collaboration server (first sign-in, DNS and certificate: [docs/stalwart.md](docs/stalwart.md)) | mail | not offered for now |
| [`wordpress`](templates/wordpress) | WordPress, the content management system (new WordPress versions arrive through OpsCrew's upgrade, not from WordPress's dashboard) | cms | available |
| [`flarum`](templates/flarum) | Flarum, the forum software | forum | available |
| [`mailcow`](templates/mailcow) | mailcow, a complete mail server suite | mail | available |
| [`vaultwarden`](templates/vaultwarden) | Vaultwarden, a Bitwarden-compatible password manager | identity | available |
| [`forgejo`](templates/forgejo) | Forgejo, a self-hosted Git forge | git | available |
| [`gitea`](templates/gitea) | Gitea, a self-hosted Git service | git | available |
| [`icecast`](templates/icecast) | Icecast 2.5.0, the Xiph.org audio streaming server (streaming to it with BUTT, Mixxx or Liquidsoap: [docs/radio.md](docs/radio.md)) | radio | available |
| [`icecast-liquidsoap`](templates/icecast-liquidsoap) | Icecast 2.5.0 with Liquidsoap 2.4.7 as its AutoDJ, and a page to upload music and skip tracks (the page, adding music and keeping a copy of it: [docs/radio.md](docs/radio.md)) | radio | available |
| [`nextcloud`](templates/nextcloud) | Nextcloud, a self-hosted file sync and collaboration suite | files | example |
| [`paperless-ngx`](templates/paperless-ngx) | Paperless-ngx, a self-hosted document management system with OCR | files | available |
| [`authentik`](templates/authentik) | authentik, an open-source identity provider (OIDC, SAML, SSO) | identity | available |
| [`uptime-kuma`](templates/uptime-kuma) | Uptime Kuma, a self-hosted uptime monitor and status page | monitoring | available |
| [`jellyfin`](templates/jellyfin) | Jellyfin, a free and open-source media server | media | available |
| [`immich`](templates/immich) | Immich, a self-hosted photo and video management solution (first sign-in and backups: [docs/immich.md](docs/immich.md)) | media | available |
| [`open-webui`](templates/open-webui) | Open WebUI, a self-hosted AI chat interface | ai | available |
| [`ollama`](templates/ollama) | Ollama, a local large language model inference server (asks for an API key; an app's server calls it with the key, a web page in the browser can't) | ai | available |
| [`n8n`](templates/n8n) | n8n, a workflow automation platform | automation | available |
| [`home-assistant`](templates/home-assistant) | Home Assistant, an open-source home automation platform | automation | available |
| [`pterodactyl`](templates/pterodactyl) | Pterodactyl Panel, a web panel for game servers (Wings nodes are connected by hand: [docs/pterodactyl.md](docs/pterodactyl.md)) | automation | available |
| [`dnssrv-node`](templates/dnssrv-node) | DNS node: PowerDNS Authoritative 4.9 behind dnsdist 2.0 on port 53, kept in sync by a pull agent | dns | available |
| [`linuxgsm-game-server`](templates/linuxgsm-game-server) | LinuxGSM Game Server (148 dedicated game servers on bare-metal Linux; 17 of them ask for a Steam account) | game | available |
| [`game-ark`](templates/game-ark) | ARK: Survival Evolved dedicated server | game | available |
| [`game-cs2`](templates/game-cs2) | Counter-Strike 2 dedicated server | game | available |
| [`game-fivem`](templates/game-fivem) | FiveM (Grand Theft Auto V) dedicated server | game | available |
| [`game-mc`](templates/game-mc) | Minecraft Java Edition dedicated server | game | available |
| [`game-mcb`](templates/game-mcb) | Minecraft Bedrock dedicated server | game | available |
| [`game-minecraft-curseforge`](templates/game-minecraft-curseforge) | Minecraft Java Edition dedicated server running a modpack from CurseForge, with your own API key. Installing a pack from CurseForge hasn't been tried on a real server yet | game | available |
| [`game-minecraft-fabric`](templates/game-minecraft-fabric) | Minecraft Java Edition with Fabric dedicated server | game | available |
| [`game-minecraft-forge`](templates/game-minecraft-forge) | Minecraft Java Edition with Forge dedicated server | game | available |
| [`game-minecraft-modrinth`](templates/game-minecraft-modrinth) | Minecraft Java Edition dedicated server running a modpack from Modrinth | game | available |
| [`game-minecraft-neoforge`](templates/game-minecraft-neoforge) | Minecraft Java Edition with NeoForge dedicated server | game | available |
| [`game-pmc`](templates/game-pmc) | PaperMC (Minecraft Java Edition) dedicated server | game | available |
| [`game-pw`](templates/game-pw) | Palworld dedicated server | game | available |
| [`game-pz`](templates/game-pz) | Project Zomboid dedicated server | game | available |
| [`game-rust`](templates/game-rust) | Rust dedicated server | game | available |
| [`game-sdtd`](templates/game-sdtd) | 7 Days to Die dedicated server | game | available |
| [`game-terraria`](templates/game-terraria) | Terraria dedicated server | game | available |
| [`game-tmodloader`](templates/game-tmodloader) | Terraria with tModLoader dedicated server | game | available |
| [`game-vh`](templates/game-vh) | Valheim dedicated server | game | available |
| [`sopel`](templates/sopel) | Sopel, an IRC bot (amd64 servers only) | bot | available |
| [`maubot`](templates/maubot) | maubot, a manager for Matrix bots; its bots are set up by hand in its web interface | bot | example |
| [`example-bot`](templates/example-bot) | Eggdrop, an IRC bot | bot | example |
| [`example-game`](templates/example-game) | Factorio, a dedicated game server | game | example |
| [`azuracast`](templates/azuracast) | AzuraCast 0.24.1, an all-in-one web radio suite (not checked on a real server yet) | radio | example |

`available` templates are offered in the dashboard. `example` templates are checked by CI but
never offered: they prove the schema fits other kinds of apps.

Project Zomboid uses an admin password you set in LinuxGSM's own config instead of the project's
secret; OpsCrew doesn't check that one's length, and LinuxGSM prints it in the container's log.

Some templates need features OpsCrew's plan doesn't have yet. Generation reports these as
blockers, and such a template can't be deployed until OpsCrew supports them.
[CONTRIBUTING.md](CONTRIBUTING.md#blockers) lists them.

The games that install through Steam (ARK, Counter-Strike 2, Palworld, Project Zomboid, Rust,
7 Days to Die and Valheim) can't be installed on a server with Docker 29.4.2, where
SteamCMD [can't reach the network](https://github.com/moby/moby/issues/52506): use 29.4.3 or later.

## What's here

- `templates/<id>/` — one template each: `template.yaml`, its starter files and its sample inputs.
- `catalog/game-controls.yaml` — shared versioned optional game-control descriptors (see
  [docs/game-controls.md](docs/game-controls.md)).
- `catalog/game-consoles.yaml`: which RCON protocol each game was verified to speak and where its
  private settings are, or why OpsCrew can't use one (see
  [docs/game-consoles.md](docs/game-consoles.md)).
- `catalog/game-settings.yaml`: the settings of each Docker game that may be edited, with their types
  and limits, or why a game has none (see [docs/game-settings.md](docs/game-settings.md)).
- `docs/immich.md` — the first steps on a new Immich, and how to back up and restore it.
- `docs/pterodactyl.md` — connecting a Wings node to the Pterodactyl template, and why the catalog
  deploys the Panel only.
- `docs/radio.md` — the radio templates: adding music, what makes a station fall silent, and snapshots.
- `docs/snapshots.md` — the templates that keep a database of their own: the pause for a snapshot on a
  server, and what may not open again after a restore in a Portainer.
- `docs/stalwart.md` — the first steps on a new Stalwart mail server: DNS, port 25, the certificate.
- `docs/game-queries.md` — how a game template says its game answers a player-count query.
- `docs/git-hosts.md` — using the templates on GitHub, GitLab, Forgejo or Gitea, and what differs.
- `docs/live-checks.md` — what is built and tested, but not yet tried on real servers and accounts.
- `schema/src/` — the shared schema, the validation and the generator. OpsCrew's dashboard uses
  a byte-for-byte copy of it.
- `scripts/` — `pnpm validate`, which CI runs over the whole catalog.
- `catalog.yaml` — the schema version the catalog is written for.

## Contributing

To add or update a template, read [CONTRIBUTING.md](CONTRIBUTING.md). It covers the folder layout,
pinning images, citing sources, what CI refuses and what a maintainer checks.

```bash
pnpm install
pnpm validate templates/<id>
```

## Licence

The catalog's licence is in [LICENSE](LICENSE). Each product keeps its own licence, which its
template names in `upstream.licence`.

## Links

- OpsCrew: https://github.com/opscrew-hub/opscrew
- OpsCrew's documentation: https://docs.opscrew.dev
- This catalog: https://github.com/opscrew-hub/templates
