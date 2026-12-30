# Immich

The [`immich`](../templates/immich) template runs Immich 4 the way
[Immich's own Compose file](https://github.com/immich-app/immich/blob/v4.0.1/docker/docker-compose.yml)
does: the server, machine learning, Valkey and Immich's PostgreSQL. It needs a server with 8 GB of
memory (Immich's minimum is 6 GB) and OpsCrew 0.2.15 or later. What this page says about snapshots of
the database, about models left out of them and about the 5 minutes a deploy waits needs OpsCrew
0.2.18.

## After the first deploy

**If the first deploy fails its health check, deploy again.** The first start prepares the database
and registers the administrator, which can take longer than the 5 minutes a deploy waits on a small
server. The next deploy goes on from there. If it fails a second time, read the app's log.

1. **Sign in** with the administrator email you chose and the generated password
   (`IMMICH_ADMIN_PASSWORD`), then change it under **Account Settings → Password**. That account is
   made before the site opens, and nobody can register: you add the others under **Administration →
   Users**. Both values are read at the first start only, so changing them later does nothing.
2. **Connect the mobile app** with the site's address and your account.
3. **Expect the first searches to wait.** Immich downloads its search and face recognition models
   (about 3 GB) when it first needs them, then keeps them.

A photo or video of more than 2 GB is refused: that is the most OpsCrew's proxy lets through. One
that takes longer than 5 minutes to upload may be cut off, so upload long videos over a fast
connection.

**Never change the database username or name after the first deploy.** The database keeps the ones
it was made with, and the server could no longer sign in.

## Backups

What an OpsCrew snapshot holds depends on where Immich runs:

| | On a server | In a Portainer |
|---|---|---|
| Photos, videos, profile pictures | yes | yes |
| Immich's own database dumps (every night at 02:00, the last 14, in the uploads folder) | yes | yes |
| The database's folder | yes: Immich stops while OpsCrew copies it, then starts again | no: OpsCrew can't stop it there |
| The machine-learning models | no: Immich downloads them again | no |

**On a server, Immich isn't reachable while its database is copied.** That happens at each snapshot
you take, each scheduled one and the one before each release. Choose a quiet hour for the schedule.

**Leave room for the snapshots.** Each one holds your whole library.
Up to 7 are on the server: the last 4 scheduled ones, unless you choose another number, and the ones
before each of the last 3 releases, which `deploy.keepSnapshots` in `opscrew/plan.yaml` sets (1 to
10).

**After a move between a server and a Portainer, generate the project's files again** for the new
place. The table's two columns come from those files: with the ones made for a Portainer, no snapshot
on a server would hold the database.

**On a Docker Swarm of your own, a snapshot is good for the photos and Immich's dumps, not for the
database's folder.** OpsCrew stops Immich there while it copies or restores a folder, but not the
database.

- **Before the first deploy,** change `snapshot: stopped` to `snapshot: none` in
  `opscrew/declared.yaml`, so that no snapshot holds that folder and no restore replaces it.
- **Take snapshots** with `npx opscrew snapshot` or on a schedule. OpsCrew takes none before a release
  there.
- **They stay on the node that keeps the data.** OpsCrew makes no copy off a Swarm, so copy the
  uploads folder elsewhere yourself.
- **To restore,** follow [Restoring from Immich's dump](#restoring-from-immichs-dump). OpsCrew doesn't
  copy the data as it was first, so take a snapshot before you start.

**In a Portainer with a Docker Swarm OpsCrew takes no snapshots of Immich,** and the `restore` commands
below don't work. Copy the uploads folder off the Swarm yourself, on a schedule: it holds the photos
and the nightly dumps. To restore, put it back and do step 2 of
[Restoring from Immich's dump](#restoring-from-immichs-dump).

Without a Swarm, turn on OpsCrew's scheduled snapshots with a copy off the server, so that a lost
server doesn't take the snapshots with it. In a Portainer, make a fresh dump before you take one by hand:
**Administration → Job Queues → Create job → Create Database Dump**.

### Restoring on a server

Not on a Docker Swarm, where you restore from [Immich's dump](#restoring-from-immichs-dump).

**Only for a snapshot taken after the project was deployed with OpsCrew 0.2.18 and this version of the
template.** An older one copied the database while it ran, so that copy may not start or may miss
data: restore from [Immich's dump](#restoring-from-immichs-dump) instead.

```bash
npx opscrew restore <snapshot id>
```

This puts the photos and the database back as they were. Afterwards the accounts and passwords are
those of the snapshot. OpsCrew first copies the data as it was, so you can go back to that.

### Restoring from Immich's dump

In a Portainer and on a Docker Swarm this is the way to restore; on a server it is for when you want
one night's database.

1. Put the uploads folder back, with its dumps:

   ```bash
   npx opscrew restore <snapshot id> --only vol_data --allow-other-version
   ```

   From the copy off the server, add its key:

   ```bash
   npx opscrew restore <snapshot id> --only vol_data --allow-other-version --from offsite --key-file <your age key>
   ```

   - `--only vol_data` puts back the uploads folder alone.
   - `--allow-other-version` lets a snapshot from before an upgrade back in. Photos and dumps fit any
     later version. Without it OpsCrew refuses such a snapshot and suggests
     `opscrew rollback … --database snapshot`. **Don't run that one** in a Portainer, or for a
     snapshot from before OpsCrew 0.2.18: it has no usable copy of the database.
2. Sign in, open **Administration → Maintenance**, expand **Restore database backup** and click
   **Restore** beside the newest dump whose name starts with `immich-db-backup`. One that starts with
   `restore-point` is the database as it was just before an earlier restore, on a new server an empty
   one. Afterwards the accounts and passwords are those of the dump.

**On a new server,** deploy the project there first, then do both steps. You sign in for step 2 with
the new project's administrator password.

**When the database no longer starts,** nobody can sign in, so give it an empty folder first. The
steps below delete the database: check that the uploads folder has a dump (`backups`), or do step 1
first. On the server, or on the computer that runs your Portainer, with your project's
name (`docker ps -a` and `docker volume ls` show the exact names):

```bash
docker stop <project>-app-1 <project>-database-1
docker run --rm -v <project>_vol_postgresql_data:/data busybox find /data -mindepth 1 -delete
docker start <project>-database-1 <project>-app-1
```

On a Docker Swarm, the stack's two services are stopped and started instead. `docker service ls` and
`docker volume ls` show the exact names. On a manager, see which node the database runs on, then stop
both:

```bash
docker service ps opscrew-<project>_database
docker service scale opscrew-<project>_app=0 opscrew-<project>_database=0
```

On the database's node, which holds its volume, empty it:

```bash
docker run --rm -v opscrew-<project>_vol_postgresql_data:/data busybox find /data -mindepth 1 -delete
```

Then on the manager, start them again:

```bash
docker service scale opscrew-<project>_database=1
docker service scale opscrew-<project>_app=1
```

Immich then starts as new, with the administrator of the first deploy and the first password: go on
with step 2.

Photos uploaded after that dump are in the folder but not in the restored database. Immich describes
[the whole procedure](https://docs.immich.app/administration/backup-and-restore), also from the
command line.

## Upgrading

**Make a dump first:** **Administration → Job Queues → Create job → Create Database Dump**. A new
version changes the database when it starts, and an older one can't use it after that. On a server,
the snapshot before the release holds the old database too, if it was taken with OpsCrew 0.2.18 and
this version of the template. Before the first deploy with them, in a Portainer and on a Docker
Swarm, the dump is the only way back.

**When an upgrade fails its health check,** OpsCrew starts the old version again, on a database the new
one may have changed already. If it doesn't work properly:

1. Look at the app's log for the reason, fix it and deploy the new version again. This is the way
   out in most cases.
2. Otherwise stay on the old version, give the database an empty folder as above and restore the dump
   you made before the upgrade.

A new major version of PostgreSQL needs a step of its own, which that version's update will describe.
