# Immich

The [`immich`](../templates/immich) template runs Immich 4 the way
[Immich's own Compose file](https://github.com/immich-app/immich/blob/v4.0.1/docker/docker-compose.yml)
does: the server, machine learning, Valkey and Immich's PostgreSQL. It needs OpsCrew 0.2.15 or later
and a server with 8 GB of memory (Immich's minimum is 6 GB).

## After the first deploy

1. **Register at once.** Open the site, click **Getting Started** and create your account. The first
   person to register becomes the administrator, and until then anyone who finds the address can be
   that person. Nobody can register after that: you add the others under **Administration → Users**.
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

**Leave room for the snapshots.** Each one holds your whole library and Immich's models (about 3 GB),
and OpsCrew keeps the last 4 scheduled ones on the server unless you choose another number.

Before you take a snapshot by hand, make a fresh dump: **Administration → Job Queues → Create job →
Create Database Dump**. Turn on OpsCrew's scheduled snapshots with a copy off the server, so that a
lost server doesn't take the snapshots with it.

### Restoring

1. Put the uploads folder back, with its dumps:

   ```bash
   npx opscrew restore <snapshot id> --only vol_data
   ```

   Without `--only vol_data`, OpsCrew would also put back the copy of the running database.
2. Restore the database from a dump:
   - **on a site with accounts:** sign in, open **Administration → Maintenance**, expand **Restore
     database backup** and click **Restore** beside the newest dump;
   - **on a new server:** deploy the project there and do step 1 first, then open the site and click
     **Restore from backup** on the welcome page instead of registering.

Photos uploaded after that dump are in the folder but not in the restored database. Immich describes
[the whole procedure](https://docs.immich.app/administration/backup-and-restore), also from the
command line.
