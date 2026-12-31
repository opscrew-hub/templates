# Snapshots of an app that keeps its own database

Some templates keep a database inside the app's own folder. A copy made while such a database is in
use may not open again. From OpsCrew 0.2.18, what happens depends on where the app runs:

- **On a server** the app stops while a snapshot copies its folder, so the copy is good.
- **In a Portainer** OpsCrew can't stop it, so the folder is copied while the app runs. Read
  [what may not open again](#in-a-portainer-what-may-not-open-again). Immich is the exception: its
  database is left out there, and [its own nightly dump](immich.md#backups) brings it back.

Your project's files say which of the two it is. When you move the app from one to the other,
generate them again for the new place.

## On a server: the app pauses

These apps stop at every snapshot: one you take, one on the schedule, and the one before each release.

| Template | What isn't reachable meanwhile |
|---|---|
| `gitea`, `forgejo` | The website, and every push and pull |
| `jellyfin` | Jellyfin, so anything that plays stops |
| `home-assistant` | Home Assistant. Its automations don't run |
| `maubot`, `sopel` | The bots |
| `immich` | Immich ([its own page](immich.md#backups)) |
| `azuracast` | Every station ([its own page](radio.md#running-azuracast)) |
| `stalwart` | Mail and calendars. Other mail servers try again later |
| `game-rust`, `game-pz` (Project Zomboid), `game-mcb` (Minecraft Bedrock), `game-fivem` | The game. Every player is disconnected |

**How long:** the time the app takes to stop, then as long as copying its folder takes, then its
start. A folder of a few hundred megabytes takes seconds. At 150 MB a second, 100 GB takes about 11
minutes, and a slow disk takes several times that. The whole folder is copied:

- **Jellyfin's media library is in it,** and so are Gitea's and Forgejo's repositories, LFS files and
  packages, and a game's installed files.
- **A snapshot needs that much free space again.** When less than 1 GB or 10% of the disk would stay
  free, OpsCrew stops nothing and takes no snapshot.

**A game with GameSrv's agent doesn't stop.** Its files are then in a folder of the agent's
(`game-data`), which OpsCrew copies while the game runs, so a world in the snapshot may not open again.
Rely on the [world backup](https://github.com/opscrew-hub/opscrew/blob/main/docs/guide/game-server-agent.md)
the agent makes before a game update: the game is stopped for that one. A world backup made while people
play has the same weakness.

**What you can do about it:**

- Set the schedule to a quiet hour, and release at one.
- Leave the folder out of one snapshot: `npx opscrew snapshot --skip files`. Nothing stops for it then.
- Release without a snapshot: set `deploy.snapshots: false` in `opscrew/plan.yaml`. You can't go back to
  the data of before a release then.

**An app that doesn't stop within 120 seconds** is ended by Docker. On a server that snapshot then fails,
the app starts again, and a deploy that waited for the snapshot stops. Run it again.

- **Bedrock, Project Zomboid and FiveM** get 30 seconds to save and end. Then LinuxGSM ends them, and the
  snapshot goes on. Each stops within a minute.
- **Rust** gets 120 seconds from LinuxGSM, longer than Docker waits. When a server needs more than about 110
  seconds to save, its snapshot fails instead of keeping a copy that may be incomplete.
- **While a game installs or updates itself,** it can't be stopped in time. Wait until it runs.
- **LinuxGSM's `warnplayerstimer`** makes a game wait for minutes before it stops. Leave it at `0`.

## In a Portainer: what may not open again

A snapshot there is a copy of files in use. Its database often opens all the same, but nobody can promise
it. `npx opscrew restore --drill` starts the app on a copy. **When that fails, the copy is bad. When it
passes, it doesn't prove Jellyfin's database or Home Assistant's history:** Jellyfin answers for a moment
before it opens its database, and Home Assistant starts without its history. For those two, rely on their
own backups below.

| Template | After a restore | Do this before |
|---|---|---|
| `jellyfin` | Its database may not open. **All accounts, libraries and what was watched are in it.** The media is copied whole | [Make Jellyfin's own backup](#jellyfin) regularly |
| `home-assistant` | Accounts, settings and automations are plain files. When the history's database doesn't open, Home Assistant sets it aside and starts a new one: the history is lost | Nothing, unless the history matters. Then use Home Assistant's own backup and download it |
| `gitea`, `forgejo` | A push made during the copy may be half there. [The index of issues may keep it from starting](#gitea-and-forgejo) | Take the snapshot while nobody pushes |
| `maubot` | The database may not open. Your bots then have to be logged in to Matrix again; the config and the plugins are plain files | Keep each bot's Matrix password |

In the commands below, `opscrew-<app>_files` is the volume of the `prod` environment. Another one has its
name in it: `opscrew-<app>-staging_files`.

For the scheduled snapshots choose an hour when nobody uses the app.

### Jellyfin

**Before:** in Jellyfin's dashboard, open **Backups** and choose **Create Backup**. It needs 5 GB of free
space, and stays in the app's folder, so the next snapshot copies it. Make a new one after you add
people, and before each update. [Jellyfin's page](https://jellyfin.org/docs/general/administration/backup-and-restore/)
says what it holds.

**After a restore, when Jellyfin doesn't start or knows nobody:** try an older snapshot first. If none
opens, put Jellyfin's backup back on the Docker host:

1. Write down the image of the app's container, which Portainer shows only while the app runs. Then stop
   the app: `npx opscrew stop`.
2. Set Jellyfin's folder aside, and find the backup's name:

   ```bash
   docker run --rm -v opscrew-<app>_files:/data busybox sh -c \
     'mv /data/config /data/config.broken && ls /data/config.broken/data/backups'
   ```

3. On the image you wrote down, set up a new Jellyfin and put the backup into it.
   Nobody else can open it meanwhile, and its password goes with the backup's accounts. Wait for
   `Startup complete`, then press Ctrl-C:

   ```bash
   docker run --rm -it -v opscrew-<app>_files:/srv/jellyfin/data \
     -e JELLYFIN_ADMIN_PASSWORD="$(date +%s%N)" <image> sh -c 'opscrew-release.sh &&
       exec /jellyfin/jellyfin --restore-archive /srv/jellyfin/data/config.broken/data/backups/<name>.zip'
   ```

4. Start the app: `npx opscrew start`. Sign in with the passwords of when you made the backup.

Accounts, libraries and settings are back. Add your plugins again. The media was never moved. Delete
`config.broken` when all is well.

**Don't start the app between steps 2 and 3.** With an empty folder Jellyfin would show its setup page to
whoever opens it first.

### Gitea and Forgejo

They repair their queues themselves, but not the index they search issues with. When that is damaged,
the app ends at its start, and its log says `Unable to initialize` and `Issue Indexer`. Delete the index
on the Docker host. The app makes a new one from its database at the next start:

```bash
docker run --rm -v opscrew-<app>_files:/data busybox rm -r /data/indexers
```

Then run `npx opscrew restart`. No issue is lost: they are in PostgreSQL.

## One environment on a server and one in a Portainer

`opscrew/declared.yaml` holds for all environments, and the plan of the one in the Portainer refuses
`snapshot: stopped`. So say it for each environment instead:

1. Remove the `snapshot` line from `opscrew/declared.yaml`.
2. Set it in each environment's `plan.yaml`: `stopped` on the server, `live` in the Portainer. A new
   environment has that file once you have run `npx opscrew design` for it.

   ```yaml
   storage:
     files:
       dir: data # as it is there; change nothing else
       snapshot: stopped # `live` in the Portainer
   ```

   Immich's database folder is under `storage.volumes` instead. Set `snapshot` on that volume: `stopped`
   on the server, `none` in the Portainer.

3. Run `npx opscrew design` and `npx opscrew provision` for each environment.

**Don't leave out the second step.** Without a `snapshot` of its own, an environment takes the one of the
plan it follows (prod's, or the plan it is promoted from). When that has none either, the folder is copied
while the app runs, on a server too. (Only on your own Docker Swarm does the app stop then.) When a later template update changes `declared.yaml`, the dashboard shows you what to
add by hand: leave the `snapshot` line out again.

## On a Docker Swarm

- **Your own:** the app stops as on a server. OpsCrew takes no snapshot before a release there, so take
  one by hand first: `npx opscrew snapshot`. It can't tell there that Docker had to end an app that took
  longer than 120 seconds, so make sure yours stops in time.
- **In a Portainer:** OpsCrew takes no snapshots of these folders. Back them up yourself.
