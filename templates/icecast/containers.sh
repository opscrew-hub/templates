#!/bin/bash
# Icecast: starts without capabilities, keeps its admin pages private, and takes a source with its
# password only. Then the three ways in which programs send a stream, for more than five minutes each:
# to port 8000 of the server, as docs/radio.md opens it, and to the HTTPS address.
kept=/var/lib/icecast
command=
settings=()
. "$(dirname "$0")/../../scripts/containers.sh"
source=$(made) relay=$(made) admin=$(made)
settings=(-e ICECAST_HOSTNAME=radio.example.com -e ICECAST_ADMIN_EMAIL=owner@example.com -e ICECAST_SOURCE_PASSWORD="$source"
  -e ICECAST_RELAY_PASSWORD="$relay" -e ICECAST_ADMIN_PASSWORD="$admin" -e ICECAST_MAX_SOURCES=8)
port=8000
app web -d -p 8000 > /dev/null; want "$(healthy web /status-json.xsl 60)" healthy "a new folder"
want "$(status web /admin/)" 404 "the admin pages"
encoder() { # a password: Icecast's first answer to an encoder, which asks before it sends any sound
  printf 'PUT /radio.mp3 HTTP/1.1\r\nHost: radio.example.com\r\nAuthorization: Basic %s\r\nContent-Type: audio/mpeg\r\nExpect: 100-continue\r\nTransfer-Encoding: chunked\r\n\r\n' \
    "$(printf 'source:%s' "$1" | base64 -w 0)" > "$work/encoder"
  docker run --rm -v "$work/encoder:/encoder:ro" --network container:$id-web --entrypoint sh docker.io/curlimages/curl:8.17.0 \
    -c '(cat /encoder; sleep 3) | timeout 5 nc 127.0.0.1 8000' 2> /dev/null | awk 'NR == 1 { print $2 }'
}
want "$(encoder wrong)" 401 "a source with another password"
want "$(encoder "$source")" 100 "a source with its password"

cat > "$work/encoder.mjs" <<'EOF_JS'
// Streams quiet MP3 frames to a mount of its own, and says how that went: node encoder.mjs <way> <to> <port>
import { connect } from "node:net";
import { connect as connectTls } from "node:tls";
const [way, to, port] = process.argv.slice(2);
const host = "radio.example.com";
const mount = `${way}-${to}.mp3`;
const ways = {
  source: ["SOURCE", "1.0", ""], // older programs
  expect: ["PUT", "1.1", "Expect: 100-continue\r\n"], // BUTT 1.45 and libshout 2.4.6: without a length
  chunked: ["PUT", "1.1", "Transfer-Encoding: chunked\r\n"], // Liquidsoap with `chunked=true`
};
const [method, version, more] = ways[way];
const key = Buffer.from(`source:${process.env.KEY}`).toString("base64");
const socket =
  to === "https"
    ? connectTls({ host: "203.0.113.2", port: 443, servername: host, rejectUnauthorized: false })
    : connect(Number(port), "host.docker.internal");
socket.write(
  `${method} /${mount} HTTP/${version}\r\nHost: ${host}\r\nAuthorization: Basic ${key}\r\nContent-Type: audio/mpeg\r\n${more}\r\n`,
);
const frame = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(413)]); // 128 kbit/s
const began = Date.now();
const seconds = () => (Date.now() - began) / 1000;
let answer = "";
socket.on("data", (data) => { answer += data; });
const sending = setInterval(() => {
  if (way !== "chunked" && !/^HTTP\/1\.\d [12]00/.test(answer)) return;
  socket.write(way === "chunked" ? Buffer.concat([Buffer.from("1a1\r\n"), frame, Buffer.from("\r\n")]) : frame);
}, 26);
const end = (text) => { console.log(text); process.exit(); };
const cut = () => { clearInterval(sending); end(seconds() < 60 ? "cut within a minute" : `cut after ${seconds()} s`); };
socket.on("error", cut).on("close", cut);
setTimeout(async () => {
  const { icestats } = await (await fetch(`http://host.docker.internal:${port}/status-json.xsl`)).json();
  const heard = [icestats.source ?? []].flat().some(({ listenurl }) => listenurl.endsWith(`/${mount}`));
  end(heard ? "on the air" : "connected, but not on the air");
}, 330_000);
EOF_JS
streams() { # way, to
  docker run --rm --name $id-$1-$2 --network $id-edge --add-host host.docker.internal:host-gateway -e KEY="$source" \
    -v "$work/encoder.mjs:/encoder.mjs:ro" "$(image node)" node /encoder.mjs "$1" "$2" "$published" > "$work/$1-$2" 2>&1
}
published=$(docker port $id-web 8000/tcp | sed -n '1s/.*://p')
proxies radio.example.com /status-json.xsl
for way in source expect chunked; do streams $way port & streams $way https & done
wait
for way in source expect chunked; do want "$(tail -1 "$work/$way-port")" "on the air" "$way, to port 8000, after 330 s"; done
for way in source expect; do want "$(tail -1 "$work/$way-https")" "cut within a minute" "$way, to the HTTPS address"; done
want "$(tail -1 "$work/chunked-https")" "on the air" "chunked, to the HTTPS address, after 330 s"
docker restart $id-web > /dev/null; want "$(healthy web /status-json.xsl 60)" healthy "after a restart"
release a -e ICECAST_SOURCE_PASSWORD=; want "exit $?, $(said 'ICECAST_SOURCE_PASSWORD must be set')" "exit 1, 1" "no source password"
finish
