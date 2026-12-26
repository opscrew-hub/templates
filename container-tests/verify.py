import base64, hashlib, http.client, json, os, socket, sys, time, uuid
from urllib.parse import urlencode
app, port, host, cmd = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
env = dict(l.rstrip("\n").split("=", 1) for l in open("app.env"))
jar = {}
def req(m, p, body=None, h=None, js=None, form=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=90)
    H = {"Host": host, "X-Forwarded-Proto": "https", "X-Forwarded-Host": host, "Origin": f"https://{host}", "Referer": f"https://{host}/", "Cookie": "; ".join(f"{k}={v}" for k, v in jar.items())}
    if js is not None: body = json.dumps(js); H["Content-Type"] = "application/json"
    if form is not None: body = urlencode(form); H["Content-Type"] = "application/x-www-form-urlencoded"
    if app == "ollama": H = {"Host": host}
    H.update(h or {}); c.request(m, p, body, H); r = c.getresponse(); d = r.read()
    for k, v in r.getheaders():
        if k.lower() == "set-cookie": n, x = v.split(";")[0].split("=", 1); jar[n] = x
    try: return r.status, json.loads(d) if d[:1] in b"[{" and d else d[:200000]
    except ValueError: return r.status, d[:200000]
ok = lambda s, what, d="": print(("ok  " if s else "FAIL"), what, "" if s else str(d)[:400]) or s
if app in ("icecast", "icecast-liquidsoap"):
    import socket
    s, d = req("GET", "/admin/"); ok(s == 404, f"admin pages are not public {s}")
    s, d = req("GET", "/status-json.xsl"); ok(s == 200, f"status {s}")
    def listen(want):
        k = socket.create_connection(("127.0.0.1", port), 15); k.sendall(f"GET /radio.mp3 HTTP/1.0\r\nHost: {host}\r\n\r\n".encode()); b = b""
        try:
            while len(b) < want: x = k.recv(65536); b += x; assert x
        except (AssertionError, OSError): pass
        return b
    if app == "icecast":
        def source(pw):
            k = socket.create_connection(("127.0.0.1", port), 15); a = base64.b64encode(f"source:{pw}".encode()).decode()
            k.sendall(f"PUT /radio.mp3 HTTP/1.1\r\nHost: {host}\r\nAuthorization: Basic {a}\r\nContent-Type: audio/mpeg\r\nExpect: 100-continue\r\nTransfer-Encoding: chunked\r\n\r\n".encode()); return k, k.recv(300)
        k, r = source("wrong"); ok(b"401" in r, "a wrong source password is refused", r); k.close()
        k, r = source(env["ICECAST_SOURCE_PASSWORD"]); ok(b" 100 " in r or b" 200 " in r, "an encoder connects with the generated password", r)
        frame = b"\xff\xfb\x90\x64" + b"\0" * 413; f = frame * 20
        import threading; stop = []
        def feed():
            while not stop: k.sendall(b"%x\r\n" % len(f) + f + b"\r\n"); time.sleep(.1)
        threading.Thread(target=feed, daemon=True).start(); time.sleep(2)
        b = listen(20000); ok(b" 200 " in b[:20] and len(b) >= 20000, f"a listener hears it, {len(b)} bytes", b[:200])
        s, d = req("GET", "/status-json.xsl"); ok("radio.mp3" in str(d), "the status names the station", d); stop.append(1)
    else:
        for i in range(30):
            b = listen(60000)
            if len(b) >= 60000: break
            time.sleep(3)
        ok(len(b) >= 60000, f"the AutoDJ plays, {len(b)} bytes", b[:200])
elif app == "pterodactyl":
    from urllib.parse import unquote
    X = lambda: {"X-XSRF-TOKEN": unquote(jar.get("XSRF-TOKEN", "")), "Accept": "application/json", "X-Requested-With": "XMLHttpRequest"}
    s, d = req("GET", "/auth/login"); ok(s == 200, f"sign-in page {s}")
    for p in ("/api/admin/locations", "/api/admin/users", "/api/client", "/api/application/users"):
        s, d = req("GET", p, h={"Accept": "application/json"}); ok(s == 401, f"closed to a stranger: {p} {s}", d)
    req("GET", "/sanctum/csrf-cookie")
    if cmd == "write": s, d = req("POST", "/auth/login", js={"user": env["PANEL_ADMIN_USERNAME"], "password": "wrong-" + "x" * 9}, h=X()); ok(s in (400, 401, 422), f"a wrong password is refused {s}", d)
    s, d = req("POST", "/auth/login", js={"user": env["PANEL_ADMIN_USERNAME"], "password": env["PANEL_ADMIN_PASSWORD"]}, h=X()); ok(s == 200 and d.get("data", {}).get("complete"), f"sign in {s}", d)
    if cmd == "write": s, d = req("POST", "/api/admin/locations", js={"short": "kept", "long": "kept location"}, h=X()); ok(s in (200, 201), f"add a location {s}", d)
    s, d = req("GET", "/api/admin/locations", h=X()); ok(s == 200 and "kept" in str(d), f"the location is there {s}", d)
    s, d = req("GET", "/api/client", h=X()); ok(s == 200, f"the client's API {s}", d)
elif app == "stalwart":
    import re, subprocess
    dc = lambda *a: subprocess.run(["docker", "compose", *a], capture_output=True, text=True, encoding="utf8", errors="replace")
    basic = lambda u, p: {"Authorization": "Basic " + base64.b64encode(f"{u}:{p}".encode()).decode()}
    def jmap(method, args, h): return req("POST", "/jmap", js={"using": ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:stalwart:jmap"], "methodCalls": [[method, args, "0"]]}, h=h)
    def wait():
        for _ in range(60):
            try:
                if req("GET", "/healthz/live")[0] == 200: return True
            except OSError: pass
            time.sleep(1)
    setup = {"accountId": "singleton", "update": {"singleton": {"defaultHostname": host, "defaultDomain": "example.com", "requestTlsCertificate": False, "generateDkimKeys": True}}}
    if cmd == "write":
        logs = dc("logs", "--no-log-prefix", "app"); m = re.findall(r"password: (\S{16})", logs.stdout + logs.stderr); ok(m, "a random setup password is in the log"); [print("::add-mask::" + x) for x in m]; tmp = basic("admin", m[-1] if m else "none")
        for w, h in (("nobody", {}), ("a wrong password", basic("admin", "admin"))):
            for meth, a in (("x:Bootstrap/get", {"ids": ["singleton"]}), ("x:Bootstrap/set", setup)):
                s, d = jmap(meth, a, h); ok(s == 401, f"setup is closed to {w}: {meth} {s}", d)
        s, d = jmap("x:Bootstrap/get", {"ids": ["singleton"]}, tmp); ok(s == 200 and "defaultHostname" in str(d), f"the setup password opens it {s}", d)
        s, d = jmap("x:Bootstrap/set", setup, tmp); u = (d.get("methodResponses", [[0, {}]])[0][1].get("updated") or {}).get("singleton") if s == 200 else None; print("::add-mask::" + str((u or {}).get("secret") or "none-made")); ok(u and u.get("secret"), f"setup makes the administrator {s}", "no secret in the answer" if s == 200 else d)
        json.dump(u or {}, open("st.json", "w")); dc("restart", "app"); ok(wait(), "it starts again after the setup")
        s, d = jmap("x:Bootstrap/set", setup, tmp); ok(s == 401, f"the setup password is over {s}", d)
    u = json.load(open("st.json")); A = basic(u.get("username", "x"), u.get("secret", "x"))
    s, d = req("GET", "/jmap/session"); ok(s == 401 or not (d.get("accounts") or d.get("username")), f"without a login the session names no account {s}", {k: d.get(k) for k in ("accounts", "username")})
    s, d = req("GET", "/jmap/session", h=A); ok(s == 200, f"the administrator signs in {s}", d); acc = (d.get("primaryAccounts") or {}).get("urn:ietf:params:jmap:mail") if s == 200 else None
    s, d = jmap("x:Bootstrap/set", setup, A); ok("only allowed in bootstrap mode" in str(d), f"the setup can't run twice {s}", d)
    if cmd == "write": s, d = jmap("Mailbox/set", {"accountId": acc, "create": {"k": {"name": "kept"}}}, A); ok("created" in str(d) and "notCreated" not in str(d), f"make a mail folder {s}", d)
    s, d = jmap("Mailbox/get", {"accountId": acc, "ids": None}, A); ok("kept" in str(d), f"the mail folder is there {s}", d)
    for p in (25, 465, 993, 995, 4190): r = dc("exec", "-T", "app", "bash", "-c", f"exec 3<>/dev/tcp/127.0.0.1/{p}"); ok(r.returncode == 0, f"mail port {p} listens", r.stderr)
    r = dc("exec", "-T", "app", "sh", "-c", "tr '\\0' '\\n' < /proc/1/environ | cut -d= -f1"); ok("AGENT_TOKEN" not in r.stdout and "STALWART_KEY" not in r.stdout, "Stalwart doesn't hold the agent's token", "")
