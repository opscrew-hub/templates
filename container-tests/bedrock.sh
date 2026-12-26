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
  venv/bin/python -I "$T/bedrock-join.py" "$IP" 2>&1 | tail -20; ports; docker logs bds 2>&1 | tail -4 | cut -c1-200
}
try "LinuxGSM's file" linuxgsm.properties ""
docker exec bds ls -la /bds | tail -40
try "LinuxGSM's file, server-ip empty" linuxgsm.properties "server-ip=\n"
try "LinuxGSM's file, the public address" linuxgsm.properties "server-public-ip=$IP\n"
try "LinuxGSM's file, both" linuxgsm.properties "server-ip=\nserver-public-ip=$IP\n"
try "both, no sign-in" linuxgsm.properties "server-ip=\nserver-public-ip=$IP\nonline-mode=false\n"
sed -i 's/^online-mode=.*/online-mode=false/' linuxgsm.properties
try "the public address, no sign-in" linuxgsm.properties "server-public-ip=$IP\n"
try "no address, no sign-in" linuxgsm.properties "server-ip=\n"
try "all three, no sign-in" linuxgsm.properties "server-ip=\nserver-public-ip=$IP\nserver-udp-ports=19132\n"
try "a host name as the address, no sign-in" linuxgsm.properties "server-ip=\nserver-public-ip=localhost.localdomain\n"
try "Mojang's own file" shipped.properties "server-public-ip=$IP\n"
