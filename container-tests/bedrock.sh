#!/bin/bash
# bedrock.sh: which lines of server.properties a Bedrock server behind a published port needs.
# Mojang's own download, run in a container of its own network, with LinuxGSM's file and variants.
W=$T/run/bedrock; mkdir -p "$W/bds"; cd "$W" || exit 1
curl -fsSL -A opscrew-template-check https://www.minecraft.net/bedrockdedicatedserver/bin-linux/bedrock-server-1.26.71.1.zip -o bds.zip
echo "dfc2a3ff333d486442b774afac16ea1ef45bdb6f52bdd894add89573fbba2bb6  bds.zip" | sha256sum -c || exit 1
unzip -q bds.zip -d bds; cp bds/server.properties shipped.properties
curl -fsSL https://raw.githubusercontent.com/GameServerManagers/Game-Server-Configs/0908d34ab7cb933ea569bf68f2d2ee03a9e31b49/mcb/server.properties -o linuxgsm.properties
printf 'FROM ubuntu:24.04\nRUN apt-get update -qq && apt-get install -y -qq libcurl4 ca-certificates > /dev/null\nCOPY bds /bds\nWORKDIR /bds\nENV LD_LIBRARY_PATH=.\nCMD ["./bedrock_server"]\n' > Dockerfile
docker build -q -t bds . ; python3 -m venv venv && venv/bin/pip -q install aiortc 2>&1 | tail -2
docker network create bds > /dev/null; IP=$(hostname -I | cut -d' ' -f1); echo "runner $IP, docker $(docker version --format '{{.Server.Version}}')"
ports() { docker exec bds sh -c 'cat /proc/net/tcp /proc/net/tcp6 | awk "\$4==\"0A\"{print \"tcp\", \$2}"; cat /proc/net/udp /proc/net/udp6 | awk "\$2~/:/{print \"udp\", \$2}"' | python3 -I -c 'import sys
print("  listens on", sorted({(l.split()[0], int(l.split(":")[-1], 16)) for l in sys.stdin}))'; }
try() { # <name> <file> <lines>
  printf '\n### %s\n' "$1"; cp "$2" p; printf '\n%b' "$3" >> p; printf '%b' "$3" | sed 's/^/  + /'
  docker rm -f bds > /dev/null 2>&1
  docker create --name bds --network bds -i -p 19132:19132/tcp -p 19132:19132/udp bds > /dev/null; docker cp -q p bds:/bds/server.properties; docker start bds > /dev/null
  for i in $(seq 1 60); do docker logs bds 2>&1 | grep -q "Server started" && break; sleep 1; done; sleep 4
  docker logs bds 2>&1 | grep -iE "port|address|ip|error|warn|started|nethernet|listen|transport" | cut -c1-200 | head -20; ports
}
sed -i 's/^compression-threshold/content-log-console-output-enabled=true\n&/' linuxgsm.properties
offers() { for o in "$@"; do echo "--- offer $o"; venv/bin/python -I "$T/bedrock-join.py" "$IP" $o 2>&1 | tail -90; ports; done; }
echo "code 37 is the open NetherNet implementations' IdentityNotAllowed, so the offers here are signed"
sed -i 's/^online-mode=.*/online-mode=false/' linuxgsm.properties
for f in "" "server-udp-ports=19132\n" "server-public-ip=$IP\n" "server-public-ip=$IP\nserver-udp-ports=19132\n"; do
  try "no sign-in" linuxgsm.properties "$f"
  offers "-id -v" "-id"
  docker logs bds 2>&1 | tail -6 | cut -c1-300
done
