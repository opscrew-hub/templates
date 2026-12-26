# bedrock-join.py <address> [port]: joins a Bedrock server as far as a client without a Microsoft
# account gets: GET /v1/join, the offer, then WebRTC over UDP, only to <address>, as a player on
# another network would. The offer names an address the server can't reach, so only a published UDP
# port can connect them.
import asyncio, json, re, sys, urllib.request, urllib.error
from aiortc import RTCPeerConnection, RTCSessionDescription, RTCConfiguration

host, port = sys.argv[1], "19132"
url = f"http://{host}:{port}/v1/join"

def http(url, data=None):
    try:
        r = urllib.request.urlopen(urllib.request.Request(url, data=data, headers={"Content-Type": "application/sdp"}), timeout=20)
        return r.status, r.read().decode("utf8", "replace")
    except urllib.error.HTTPError as e: return e.code, e.read().decode("utf8", "replace")
    except Exception as e: return 0, repr(e)

async def main():
    code, body = http(url)
    print("GET /v1/join:", code, body[:300])
    if code != 200: print("RESULT no answer over TCP"); return 1
    pc = RTCPeerConnection(RTCConfiguration(iceServers=[]))
    opened = []
    for name in ("ReliableDataChannel", "UnreliableDataChannel"):
        c = pc.createDataChannel(name); c.on("open", lambda n=name: opened.append(n))
    pc.on("iceconnectionstatechange", lambda: print("ice", pc.iceConnectionState))
    pc.on("connectionstatechange", lambda: print("connection", pc.connectionState))
    await pc.setLocalDescription(await pc.createOffer())
    offer = pc.localDescription.sdp
    if "-real" not in sys.argv: offer = re.sub(r"(a=candidate:\S+ \d \S+ \d+ )\S+", r"\g<1>203.0.113.50", offer)
    if "-one" in sys.argv: # one candidate and one fingerprint, as Mojang's guide shows an offer
        first = next((l for l in offer.splitlines() if l.startswith("a=candidate")), None)
        out = [l for l in offer.splitlines() if (not l.startswith("a=candidate") or l == first) and (not l.startswith("a=fingerprint") or "sha-256" in l)]
        offer = "\r\n".join(out) + "\r\n"
    code, answer = http(url + "/1234567890123456789", offer.encode())
    print("POST offer:", code, len(answer), "bytes")
    if "-v" in sys.argv:
        print("\n".join("  > " + l[:160] for l in offer.splitlines())); print("\n".join("  < " + l[:160] for l in answer.splitlines()))
    if code // 100 != 2: print("RESULT offer refused"); return 2
    candidates = re.findall(r"a=candidate:[^\r\n]+", answer)
    for c in candidates: print("  the server names", c)
    keep = [c for c in candidates if c.split()[4] == host]
    if not keep: print("RESULT the server names no address a player reaches"); return 3
    lines = [l for l in answer.splitlines() if not l.startswith("a=identity") and (not l.startswith("a=candidate:") or l in keep)]
    await pc.setRemoteDescription(RTCSessionDescription("\r\n".join(lines) + "\r\n", "answer"))
    for _ in range(40):
        if len(opened) == 2 or pc.connectionState in ("failed", "closed"): break
        await asyncio.sleep(0.5)
    print("RESULT", "connected over UDP, data channels open" if opened else f"not connected: ice {pc.iceConnectionState}, {pc.connectionState}")
    ok = bool(opened) or pc.iceConnectionState in ("completed", "connected")
    await pc.close(); return 0 if ok else 4
sys.exit(asyncio.run(main()))
