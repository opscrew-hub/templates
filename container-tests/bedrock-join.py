# bedrock-join.py <address> [port]: joins a Bedrock server as far as a client without a Microsoft
# account gets: GET /v1/join, the offer, then WebRTC over UDP, only to <address>, as a player on
# another network would. The offer names an address the server can't reach, so only a published UDP
# port can connect them.
import asyncio, base64, json, re, sys, time, urllib.request, urllib.error
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils
from aiortc import RTCPeerConnection, RTCSessionDescription, RTCConfiguration

host, port = sys.argv[1], "19132"
url = f"http://{host}:{port}/v1/join"

def http(url, data=None):
    try:
        r = urllib.request.urlopen(urllib.request.Request(url, data=data, headers={"Content-Type": "application/sdp"}), timeout=20)
        return r.status, r.read().decode("utf8", "replace")
    except urllib.error.HTTPError as e: return e.code, e.read().decode("utf8", "replace")
    except Exception as e: return 0, repr(e)

b64 = lambda b: base64.urlsafe_b64encode(b).decode().rstrip("=")
def identity(fingerprint):
    """The offer's signed identity, as Mojang's guide describes it. The key is made here, so only a
    server that asks for no sign-in (online-mode=false), as this test's own does, may take it."""
    key = ec.generate_private_key(ec.SECP384R1())
    pub = base64.b64encode(key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)).decode()
    def sign(head, body):
        r_, s_ = utils.decode_dss_signature(key.sign(f"{head}.{body}".encode(), ec.ECDSA(hashes.SHA384())))
        return b64(r_.to_bytes(48, "big") + s_.to_bytes(48, "big"))
    js = lambda o: b64(json.dumps(o, separators=(",", ":")).encode())
    now = int(time.time()); head = js({"alg": "ES384", "x5u": pub})
    body = js({"cpk": pub, "iat": now, "exp": now + 300, "xname": "Tester", "xid": "", "mid": ""})
    token = f"{head}.{body}.{sign(head, body)}"
    head = js({"alg": "ES384"}); algorithm, digest = fingerprint.split(" ")
    prints = f"{head}..{sign(head, js({'fingerprint': [{'algorithm': algorithm, 'digest': digest}]}))}"
    return base64.b64encode(json.dumps({"idp": {"domain": "authorization.franchise.minecraft-services.net", "protocol": "default"},
        "assertion": json.dumps({"token": token, "fingerprints": prints}, separators=(",", ":"))}, separators=(",", ":")).encode()).decode()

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
    if "-id" in sys.argv: # one fingerprint and its identity, before the first m= line
        mark = next(l for l in offer.splitlines() if l.startswith("a=fingerprint:sha-256"))
        out = [l for l in offer.splitlines() if not l.startswith("a=fingerprint")]
        i = next(n for n, l in enumerate(out) if l.startswith("m="))
        out[i:i] = [mark, "a=identity:" + identity(mark.split(":", 1)[1])]
        offer = "\r\n".join(out) + "\r\n"
    code, answer = http(url + "/1234567890123456789", offer.encode())
    print("POST offer:", code, len(answer), "bytes")
    if "-v" in sys.argv:
        print("\n".join("  > " + l[:160] for l in offer.splitlines())); print("\n".join("  < " + l[:160] for l in answer.splitlines()))
    if code // 100 != 2 or not answer.startswith("v="): print("RESULT offer refused:", answer[:80]); return 2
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
