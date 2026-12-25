# Pterodactyl

[Pterodactyl](https://pterodactyl.io) has two parts
([how it works](https://docs.pterodactyl.io/v2/project/how-it-works)):

- the **Panel**, the website where you manage users, nodes and servers. The
  [`pterodactyl`](../templates/pterodactyl) template deploys it;
- **Wings**, the service that runs the game servers in Docker containers, on each node. The catalog
  can't deploy it yet ([why](#why-the-catalog-cant-deploy-wings)). You connect a node that runs it.

The template runs the Panel 2.0 behind OpsCrew's HTTPS proxy, with MySQL, a private Valkey (Redis)
container, a queue worker and the scheduler. It needs OpsCrew 0.2.15 or later.

## After the first deploy

1. Read the first administrator's password (`PANEL_ADMIN_PASSWORD`) from your project's secrets, and
   log in at the Panel's address with the admin email or username you gave.
2. Change the password and turn on two-factor authentication on your account page. The template
   creates the administrator once, while the Panel has no user, and never touches it again.

**Never change `APP_KEY` or `HASHIDS_SALT`.** OpsCrew generates each once, and every deploy uses the
same ones. The key encrypts node tokens, database passwords and two-factor secrets in the Panel's
database: with another key, or without it, they can't be read, not even from a backup. Keep your
project's recovery copy of its secrets. The key the Panel uses is the SHA-256 of the secret, or the
secret itself when it starts with `base64:`.

**Give the worker 90 seconds to stop,** as Pterodactyl's image asks: set `stopGraceSeconds: 90` for
`worker` in `opscrew/plan.yaml`. OpsCrew's default is 30 seconds, so a deploy could cut off a job,
such as a server's installation, and the queue would then run it again.

Two things differ from Pterodactyl's own installation:

- **Extensions are off**, so that only the pinned Panel's code runs, and `php artisan p:upgrade`
  isn't used: a new version comes as a new release of the template.
- **Settings come from the environment** (`APP_ENVIRONMENT_ONLY=true`): change the address, mail and
  the other settings in your OpsCrew project, not in the Panel's admin area.

## Connecting a Wings node

Use a Linux server that doesn't hold the Panel or your other apps: Wings runs as root and controls
its server's Docker. Pterodactyl supports Ubuntu 22.04, 24.04 and 26.04, and Debian 12 and 13.

1. **Install Docker and Wings** on the node, as
   [Installing Wings](https://docs.pterodactyl.io/v2/wings/installing) says.
2. **Give the node a domain name**, such as `node1.example.com`, and a certificate for it
   ([Creating SSL Certificates](https://docs.pterodactyl.io/v2/guides/tutorials/ssl-certificates)).
   The Panel is served over HTTPS, so browsers refuse a node without it.
3. **Open its ports** in its firewall:

   | From | Port | For |
   |---|---|---|
   | Browsers and the Panel | 8080/tcp | Wings: consoles, files, creating servers |
   | SFTP users | 2022/tcp | The game servers' files |
   | Players | each server's own ports | The games |

   The node also needs to reach the Panel's address on 443.
4. **Create the node** in the Panel: a location under **Admin → Locations**, then **Admin → Nodes →
   New node** with the domain name and **Communicate Over SSL** on
   ([Creating a Node](https://docs.pterodactyl.io/v2/guides/configuration/add-node)).
5. **Add allocations**: the node's IP address and the ports its game servers may use.
6. **Connect Wings**: on the node's **Configuration** tab, click **Generate Token** and run the
   command it shows on the node, then start Wings. The file it writes,
   `/etc/pterodactyl/config.yml`, holds the node's token: keep it on the node only.

The node's **About** tab shows Wings' version once the two are connected.

If the Panel's address is behind a proxy that asks visitors for a login or a browser check, let the
nodes through: Wings calls the Panel under `/api/remote`.

## Why the catalog can't deploy Wings

Assessed on 2026-12-25 against Wings 1.13.6 and its own
[Compose file](https://github.com/pterodactyl/wings/blob/v1.13.6/docker-compose.example.yml). Each
line is a blocker of its own:

| Wings needs | The catalog and OpsCrew |
|---|---|
| The host's Docker socket and `/var/lib/docker/containers`: it creates every game server's container itself. | A companion can't mount the Docker socket, and a kept folder is a volume of its own, never a host path. The socket gives control of the whole server, other apps included. |
| Root on the host, and the same `/var/lib/pterodactyl` path on the host and in its container. | OpsCrew starts containers with every capability dropped and `no-new-privileges`. |
| Its node's token, in `config.yml`. The Panel makes it when an administrator creates the node, so after the Panel is deployed. | A template's secret is given or generated before the deploy. None comes from a running app. |
| A port for each game server, chosen later in the Panel, opened by containers OpsCrew doesn't know. | A template lists each public port, at most 32, and the plan's approval covers those only. |
| A certificate for its own domain name, read from files. | OpsCrew's proxy holds the certificates, for the app's web address. |

Deploying Wings would take a node of its own as a new kind of target in OpsCrew, with these
privileges stated in its plan. The template doesn't work around any of these rules.
