"""rcon.py <kind> <host> <port>, the password in PW: does the server's remote console take it?"""
import base64, os, socket, struct, sys, time
kind, host, port, pw = sys.argv[1], sys.argv[2], int(sys.argv[3]), os.environ["PW"]

def source():
    s = socket.create_connection((host, port), 10); s.settimeout(10)
    def send(i, t, body): p = struct.pack("<ii", i, t) + body.encode() + b"\0\0"; s.sendall(struct.pack("<i", len(p)) + p)
    def read(n):
        b = b""
        while len(b) < n:
            c = s.recv(n - len(b))
            if not c: raise ConnectionError("closed")
            b += c
        return b
    send(7, 3, pw)
    for _ in range(2):
        n, = struct.unpack("<i", read(4)); i, t = struct.unpack("<ii", read(n)[:8])
        if t == 2: return i == 7
    return False

def web():
    s = socket.create_connection((host, port), 10); s.settimeout(10)
    key = base64.b64encode(os.urandom(16)).decode()
    s.sendall(f"GET /{pw} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode())
    if b" 101 " not in s.recv(4096).split(b"\r\n")[0]: return False
    body = b'{"Identifier":77,"Message":"playerlist","Name":"t"}'; mask = os.urandom(4)
    s.sendall(bytes([0x81, 0x80 | len(body)]) + mask + bytes(c ^ mask[i % 4] for i, c in enumerate(body)))
    end = time.time() + 10; got = b""
    while time.time() < end:
        c = s.recv(65536)
        if not c: return False
        got += c
        if b'"Identifier": 77' in got or b'"Identifier":77' in got: return True
    return False

for i in range(int(os.environ.get("TRIES", "1"))):
    try: print("taken" if (web if kind == "web" else source)() else "refused"); break
    except OSError as e: last = e; time.sleep(10)
else: print("no console:", last)
