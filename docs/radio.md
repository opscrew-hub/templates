# Radio stations

What the three radio templates leave for you: adding the music, keeping a copy of it, and knowing
what makes a station fall silent.

| Template | What plays | The music's folder | In a snapshot |
|---|---|---|---|
| [`icecast`](../templates/icecast) | What your own encoder sends (BUTT, Mixxx or Liquidsoap on your computer) | None | Icecast's access log |
| [`icecast-liquidsoap`](../templates/icecast-liquidsoap) | Liquidsoap, from a music folder | `/var/lib/liquidsoap` | The access log, not the music |
| [`azuracast`](../templates/azuracast) (not checked on a real server yet, so the dashboard doesn't offer it) | AzuraCast's AutoDJ and live DJs | `/var/azuracast/stations` | The database, uploaded artwork and AzuraCast's own backups, not the music |

## No proxy in front of a station

A proxy or CDN can cut a stream or hold it back, and every listener's traffic counts there. From OpsCrew
0.2.18 the templates say `app.streaming: true`, and `npx opscrew provision` refuses a station behind
Cloudflare's proxy, another CDN or a tunnel, also one deployed before.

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
- **A deploy, a restart and an AzuraCast snapshot** interrupt every kind of station for a moment.
  Listeners' players have to connect again.

## Adding music to Icecast with Liquidsoap

Copy the files to the server first, for example with `scp -r music <user>@<server>:`. Then, on the
server, put them in Liquidsoap's folder, readable by everyone. `<project>` is your project's name;
`docker volume ls` shows the exact name:

```bash
docker run --rm -v ~/music:/from:ro -v <project>_vol_liquidsoap:/to busybox \
  sh -c 'mkdir -p /to/music && cp -r /from/. /to/music/ && chmod -R a+rX /to'
```

For the fallback audio, copy to `/to/fallback` instead. The new files play within a minute, without a
restart.

In AzuraCast, upload the music on its own **Music Files** page.

## Snapshots leave the music out

From OpsCrew 0.2.18, a snapshot holds no music, because each one would copy the whole library onto the
same disk. For AzuraCast that also leaves out **recordings of live shows and podcast episodes.**

- **Keep a copy of the music somewhere else.** When the server is lost, no snapshot brings it back, not
  even a copy off the server.
- **`npx opscrew restore` on the same server** leaves the music as it is.
- **On a new server** the folder starts empty. Icecast with Liquidsoap is silent until you add the
  music as above. AzuraCast's stations stay silent until it has started a second time, because it writes
  their programs only after the first start: stop and start it once, as below.

An older OpsCrew still copies the music into every snapshot.

### AzuraCast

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
- **There is no rollback** to an earlier version: a newer one changes the database when it starts.
  Restore the snapshot from before the update instead.
