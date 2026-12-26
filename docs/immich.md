# Immich

The [`immich`](../templates/immich) template runs Immich 4 the way
[Immich's own Compose file](https://github.com/immich-app/immich/blob/v4.0.1/docker/docker-compose.yml)
does: the server, machine learning, Valkey and Immich's PostgreSQL. It needs OpsCrew 0.2.15 or later
and a server with 8 GB of memory (Immich's minimum is 6 GB).

## After the first deploy

**If the first deploy fails its health check, deploy again.** The first start prepares the database
and registers the administrator, which can take longer than a deploy waits on a small server. The
next deploy goes on from there. If it fails a second time, read the app's log.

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

Your photos and your database are backed up in two different ways:

| What | How | Restore it with |
|---|---|---|
| Photos, videos, profile pictures | OpsCrew's snapshot copies the uploads folder. | `opscrew restore` |
| The database: accounts, albums, faces, where each file is | Immich writes a dump into the uploads folder every night at 02:00 and keeps the last 14, so each snapshot holds them too. | Immich's **Administration → Maintenance** |

**Don't count on the snapshot's copy of the database's own folder.** OpsCrew copies it file by file
while the database runs, and PostgreSQL
[needs it stopped for that](https://www.postgresql.org/docs/19/backup-file.html), so the copy may not
start or may miss data. That is why the steps below restore the uploads folder only.

**A snapshot can fail for the same reason:** the copy stops when a file of the database disappears or
shrinks while it is read. OpsCrew then says so and keeps the version that runs; before a release, run
the deploy again.

**Leave room for the snapshots.** Each one holds your whole library and Immich's models (about 3 GB).
Up to 7 are on the server: the last 4 scheduled ones, unless you choose another number, and the ones
before each of the last 3 releases, which `deploy.keepSnapshots` in `opscrew/plan.yaml` sets (1 to
10).

Before you take a snapshot by hand, make a fresh dump: **Administration → Job Queues → Create job →
Create Database Dump**. Turn on OpsCrew's scheduled snapshots with a copy off the server, so that a
lost server doesn't take the snapshots with it.

### Restoring

1. Put the uploads folder back, with its dumps:

   ```bash
   npx opscrew restore <snapshot id> --only vol_data --allow-other-version
   ```

   From the copy off the server, add its key:

   ```bash
   npx opscrew restore <snapshot id> --only vol_data --allow-other-version --from offsite --key-file <your age key>
   ```

   - `--only vol_data` leaves out the copy of the running database.
   - `--allow-other-version` lets a snapshot from before an upgrade back in. Photos and dumps fit any
     later version. Without it OpsCrew refuses such a snapshot and suggests
     `opscrew rollback … --database snapshot`. **Don't run that one:** it puts back the copy of the
     running database.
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

Immich then starts as new, with the administrator of the first deploy and the first password: go on
with step 2.

Photos uploaded after that dump are in the folder but not in the restored database. Immich describes
[the whole procedure](https://docs.immich.app/administration/backup-and-restore), also from the
command line.

## Upgrading

**Make a dump first:** **Administration → Job Queues → Create job → Create Database Dump**. A new
version changes the database when it starts, and an older one can't use it after that, so the dump is
the only way back.

**When an upgrade fails its health check,** OpsCrew starts the old version again, on a database the new
one may have changed already. If it doesn't work properly:

1. Look at the app's log for the reason, fix it and deploy the new version again. This is the way
   out in most cases.
2. Otherwise stay on the old version, give the database an empty folder as above and restore the dump
   you made before the upgrade.

A new major version of PostgreSQL needs a step of its own, which that version's update will describe.
