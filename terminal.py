"""Runs a container script in a terminal: once to its end, once stopped with Ctrl-C."""
import os, pty, select, subprocess, sys, time


def ours():
    out = ""
    for what in (["ps", "-a", "--format", "{{.Names}}"], ["network", "ls", "--format", "{{.Name}}"],
                 ["volume", "ls", "--format", "{{.Name}}"], ["image", "ls", "--format", "{{.Repository}}"]):
        out += subprocess.run(["docker", *what], capture_output=True, text=True, check=True).stdout
    return [name for name in out.split() if name.startswith("tpl-")]


def run(script, stop):
    pid, fd = pty.fork()
    if pid == 0:
        os.execvp("bash", ["bash", script])
    sent = None
    end = time.time() + 900
    while time.time() < end:
        if select.select([fd], [], [], 0.2)[0]:
            try:
                data = os.read(fd, 4096)
            except OSError:
                break
            if not data:
                break
            sys.stdout.write(data.decode(errors="replace").replace("\r", ""))
            sys.stdout.flush()
        if stop and not sent and any(name.endswith("-a") for name in ours()):
            time.sleep(1)
            os.write(fd, b"\x03")
            sent = time.time()
    code = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
    return code, round(time.time() - sent, 1) if sent else None


bad = 0
for script, stop, wanted in (("templates/icecast/containers.sh", False, 0), ("templates/uptime-kuma/containers.sh", True, 130)):
    code, seconds = run(script, stop)
    left = ours()
    ok = code == wanted and not left and (seconds is not None) == stop
    bad |= not ok
    print("ok  " if ok else "FAIL", f"{script} in a terminal, Ctrl-C {stop}: exit {code}, ended after {seconds} s, left {left}", flush=True)
sys.exit(bad)
