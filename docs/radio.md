# Radio stations

What the three radio templates leave for you: sending a stream, adding the music, keeping a copy of it, and knowing
what makes a station fall silent.

| Template | What plays | The music's folder | In a snapshot |
|---|---|---|---|
| [`icecast`](../templates/icecast) | What a program on your own computer sends ([how](#sending-a-stream-to-icecast)) | None | Icecast's access log |
| [`icecast-liquidsoap`](../templates/icecast-liquidsoap) | Liquidsoap, from a music folder | `/var/lib/liquidsoap` | The music, the fallback audio and the access log |
| [`azuracast`](../templates/azuracast) (not checked on a real server yet, so the dashboard doesn't offer it) | AzuraCast's AutoDJ and live DJs | `/var/azuracast/stations` | The database, uploaded artwork and AzuraCast's own backups, not the music |

## No proxy in front of a station

A proxy or CDN can cut a stream or hold it back, and every listener's traffic counts there. From OpsCrew
0.2.18 the templates say `app.streaming: true`, and `npx opscrew provision` refuses a station behind
Cloudflare's proxy, another CDN or a tunnel. A station deployed before is refused once its project takes
the updated template.

- **A domain at Cloudflare** is put behind its proxy, or a tunnel, unless you choose otherwise. Choose
  **DNS only** when OpsCrew asks how to serve the site, or follow what the refusal says to change.
- **A server the internet can't reach** needs a tunnel, so it can't run a station.

## When a station falls silent

- **Icecast alone** plays only while your encoder is connected. When it disconnects, the stream ends
  and listeners are cut off.
- **Icecast with Liquidsoap** is silent from the first deploy until you add audio, and again whenever
  both the `music` and the `fallback` folder have nothing to play. The stream then ends instead of
  sending silence, so RadioSrv can tell that the station is off the air. **Put at least one file in
  `fallback`:** it plays when the music folder is empty or can't be read. Both folders are read again
  every 60 seconds.
- **AzuraCast** plays its own error message when it has no music. The station then counts as on the
  air, so nothing warns you: listen to it after a restore. It also plays that message for up to ten
  minutes after you add the first station with its music.
- **A deploy or a restart** interrupts every kind of station, and so does a new password for one of its
  parts (`npx opscrew rotate`). A snapshot of AzuraCast does too, for as long as it takes to stop and
  start. Listeners' players have to connect again.

## Sending a stream to Icecast

With the `icecast` template, the music comes from a program on your own computer. Which one you use
decides how it connects. (For a station that plays by itself, take `icecast-liquidsoap`.)

**Liquidsoap** streams to the station's HTTPS address, so its password is encrypted and there is nothing to
open. It needs both `method="put"` and `chunked=true`, or it is cut off again and again:

```liquidsoap
output.icecast(%mp3, host="<your station>", port=443, transport=http.transport.ssl(),
  method="put", chunked=true, password="<ICECAST_SOURCE_PASSWORD>", mount="/radio.mp3", radio)
```

**BUTT, Mixxx** and most other programs can't use the HTTPS address: they connect, are cut off within
seconds and connect again. They need Icecast's own port, 8000, open on the server. When you create the
app in the dashboard, turn on **Let BUTT, Mixxx and similar programs broadcast to the station**. It is off
unless you do.

The program then connects to your station's address, without `https://`, with these: type Icecast, port
`8000`, no SSL or TLS, user `source`, password `ICECAST_SOURCE_PASSWORD` from the project's vault,
mountpoint `radio.mp3`, format MP3.

For a station that already runs, or without the dashboard, open the port in the project. In
`opscrew/declared.yaml`, add this to the `app` that is already there, then run `npx opscrew design` and `npx
opscrew provision`:

```yaml
app:
  publicPorts: # add these four lines; change nothing else
    - port: 8000
      protocol: tcp
      purpose: The encoder
```

To close it again, take these lines out of `opscrew/declared.yaml` and out of `opscrew/plan.yaml`, then run
the same two commands. The plan keeps the port when you change only the first file.

- **The password isn't encrypted on its way,** so use it for this only. Whoever reads it can put their own
  audio on the air. `npx opscrew rotate app:ICECAST_SOURCE_PASSWORD` makes a new one.
- **With a public port, each deploy stops the station for a moment,** because the old release has to end
  before the new one starts. Set your program to connect again by itself.
- **On a server OpsCrew made for another app,** the port opens once you also run `npx opscrew design` and
  `npx opscrew provision` in that first app's folder.
- **A Portainer** can open the port only when it runs a Docker Swarm. On any other Portainer, and on a
  server at home, use Liquidsoap.

## The station page

A station with Liquidsoap has a page of its own, at `https://<your station>/studio/`. There you upload,
list and delete audio files, see what plays and how many people listen, skip a track, and disconnect
a live DJ. It does nothing else.

**Sign in** with `STATION_PAGE_PASSWORD` from your project's vault. You are signed out after twelve hours,
and with every deploy. When the page is closed or in the background, two hours are enough; a page left open
in view never counts as unused, because it asks every ten seconds what plays. So sign out on a computer
that others use.

After ten wrong passwords in fifteen minutes, that visitor's address has to wait, and all others can still
sign in. (On a Docker Swarm all visitors have the same address, so there someone else's wrong guesses can
make you wait too, for fifteen minutes at a time.)

To change the password, run `npx opscrew rotate app:STATION_PAGE_PASSWORD`. Everyone is signed out.
**The stream stops for a moment,** because Liquidsoap starts again, and listeners have to connect again.

**Uploading:**

- MP3, OGG, Opus, FLAC, M4A and WAV files, up to 500 MB each, one after the other. A file that isn't
  audio inside is refused.
- **Music** plays in random order. **Fallback** plays when the music folder has nothing to play: keep at
  least one file there.
- A new file joins within about a minute of the upload and plays when its turn comes.
- A tenth of the disk, and at least 1 GB, stays free for the station's snapshots. When an upload would take
  that, the page refuses it.
- A deploy or a restart ends an upload that is running. Nothing of it stays: upload the file again.

**A whole library** goes faster over SSH, [as below](#adding-music-to-icecast-with-liquidsoap).

**"This folder belongs to another user on the server"** means that the folder was made over SSH, before the
page existed. Hand it over once, on the server:

```bash
docker run --rm -v <project>_vol_liquidsoap:/to busybox chown -R 1000:999 /to
```

**The risk.** The page is on the internet, and its password is all that protects it. Whoever has the
password can put their own audio on the air and delete yours. The page's program runs in a container of
its own, without Icecast's passwords and the radio agent's token, and without a shell on the server.
Someone who breaks into it could still change the audio files and read Icecast's access log, with your
listeners' addresses, because OpsCrew gives every part of an app the app's folders.

**The `icecast` template has no such page:** there the music comes from your own encoder, so there is
nothing to upload.

### Letting a DJ go live

A DJ with a program such as BUTT or Mixxx can take over the station from anywhere. When you create the
app in the dashboard, turn on **Take a live DJ**. It is off unless you do. It also opens the DJ's own port,
8005, because such programs can't stream through the station's HTTPS address.

The DJ's program connects to your station's address, without `https://`, with these: type Icecast, port
`8005`, no SSL or TLS, user `source`, password `STATION_DJ_PASSWORD` from the project's vault, mountpoint
`live`, format MP3 or OGG.

For a station that already runs, or without the dashboard:

1. In `opscrew/declared.yaml`, add this to the companion `liquidsoap`, then run `npx opscrew design` and
   `npx opscrew provision`:

   ```yaml
   companions:
     - name: liquidsoap
       publicPorts: # add these four lines; change nothing else
         - port: 8005
           protocol: tcp
           purpose: The live DJ
   ```

2. Run `npx opscrew values set STATION_LIVE_DJ` and enter `true`.

To turn it off again, take the lines out, run the first two commands again, and set `STATION_LIVE_DJ` to
`false`.

- **The DJ takes over at once,** on the same address as your music, which goes on when the DJ leaves.
  Players run some seconds behind, so DJs who listen to the station hear themselves with that delay.
- **Disconnect the DJ** on the page ends the connection, but most programs connect again by themselves. To
  keep someone out, change the password with `npx opscrew rotate app:STATION_DJ_PASSWORD`. The stream
  stops for a moment then too.
- **The password isn't encrypted on its way,** so use it for this only. It opens nothing but the live input.
- **With a public port, each deploy stops the station's web address for a moment,** before the new
  release starts.
- **On a server OpsCrew made for another app,** the port opens once you also run `npx opscrew design` and
  `npx opscrew provision` in that first app's folder.
- **A Portainer** can open the port only when it runs a Docker Swarm. On any other Portainer, and on a
  server at home, a DJ can't go live.

## Adding music to Icecast with Liquidsoap

For a few files, use [the station page](#the-station-page). For a whole library, copy the files to the
server first, for example with `scp -r music <user>@<server>:`. Then, on the server, put them in
Liquidsoap's folder, readable by everyone and owned by the station page's user. `<project>` is your
project's name; `docker volume ls` shows the exact name:

```bash
docker run --rm -v ~/music:/from:ro -v <project>_vol_liquidsoap:/to busybox \
  sh -c 'mkdir -p /to/music && cp -r /from/. /to/music/ && chmod -R a+rX /to && chown -R 1000:999 /to'
```

For the fallback audio, copy to `/to/fallback` instead. The new files play within a minute, without a
restart.

In AzuraCast, upload the music on its own **Music Files** page.

## The music and snapshots

### Icecast with Liquidsoap: the music is in every snapshot

A snapshot copies the whole library, and a restore brings it back. The copies are on the same disk as
the music:

- **Up to 7 copies by default:** one for each of the last 3 versions, and 4 more when a snapshot
  schedule is on. Snapshots you take by hand come on top. The template's 40 GB disk holds about 8 GB
  of music with 3 copies of it.
- **With less than 10% of the disk free,** a deploy goes ahead without its snapshot.

With a large library you may want to leave the music out. That needs OpsCrew 0.2.18. In
`opscrew/declared.yaml`, change `snapshot: live` to `snapshot: none` on the `liquidsoap` volume:

```yaml
storage:
  volumes:
    - name: liquidsoap
      dir: liquidsoap
      snapshot: none # was `live`; change nothing else
```

Then run `npx opscrew design` and `npx opscrew provision`. From then on,
[When the music is left out](#when-the-music-is-left-out) holds for your station too. To have it in
snapshots again, set it back to `live` and run both commands again.

- **Change it in `declared.yaml`, not only in `opscrew/plan.yaml`:** the next `design` writes the
  plan's volumes from `declared.yaml` again.
- **An update of the template keeps your change.** The dashboard never overwrites a file you changed.
  When the update changes `declared.yaml` too, it shows you what to add by hand.

### AzuraCast: the music is left out

From OpsCrew 0.2.18, a snapshot holds the database, the uploaded artwork and AzuraCast's own backups,
but not the `stations` folder: no music, **no recordings of live shows and no podcast episodes.** Each
snapshot would copy the whole library onto the same disk. An older OpsCrew still copies it.

To have the music in snapshots, change `snapshot: none` to `snapshot: live` on the `stations` volume in
`opscrew/declared.yaml`, and run the same two commands. Choose a disk that holds the library once more
for each snapshot kept.

### When the music is left out

- **Keep a copy of it somewhere else.** When the server is lost, no snapshot brings it back, not even a
  copy off the server.
- **`npx opscrew restore` on the same server** leaves the music as it is. The music in an older
  snapshot isn't restored either.
- **`npx opscrew retarget`,** which moves the station to another server, takes the music along, as long
  as the old server still runs.
- **After a restore on a new server** the music's folder is empty. Icecast with Liquidsoap is silent
  until you add the music, on [the station page](#the-station-page) or over SSH. AzuraCast's stations stay silent until it has started a second time,
  because it writes their programs only after the first start: stop and start it once, as below.

## Running AzuraCast

- **Sign in with the administrator OpsCrew made.** The email address is the one from the template's
  form, the password is `AZURACAST_ADMIN_PASSWORD` in the project's vault. AzuraCast has that account
  before its web address opens, so nobody else can take the station. It then leads you through adding
  the first station. Change the password in AzuraCast: the one in the vault is only read while there is
  no account.
- **A snapshot takes every station off the air.** OpsCrew stops AzuraCast while it copies the database,
  which can't be copied safely while it runs: at every snapshot by hand, on a schedule and before each
  release. The database is small, so most of the pause is AzuraCast stopping and starting. Schedule
  snapshots for a quiet hour.
- **Playlists come back, their songs only with the files.** The database remembers which song is in
  which playlist. While the media folder is empty, AzuraCast keeps that. As soon as it finds one file,
  it forgets every song whose file is missing. So on a new server, **put the whole library back
  while AzuraCast is stopped:** stop it with `npx opscrew stop`, copy each station's `media` folder on
  the server, and start it with `npx opscrew start`:

  ```bash
  docker run --rm -v ~/media:/from:ro -v <project>_vol_stations:/to busybox \
    sh -c 'mkdir -p /to/<station>/media && cp -r /from/. /to/<station>/media/ && chown -R 1000:1000 /to/<station>'
  ```

- **AzuraCast's own backups** are off at first, and hold the music unless you exclude it. Snapshots do
  copy the folder they are kept in, so leave the media out there, or send them to a storage location
  outside the server.
- **Going back from an update** needs the database of before it, because a newer version changes the
  database when it starts. First check that `npx opscrew snapshot list` shows a snapshot of that
  version. To go back, run `npx opscrew rollback --to <version> --database snapshot`, never a rollback
  that keeps the database. Everything AzuraCast stored since the update is lost.
