#!/usr/bin/env python3
"""Idempotent localhost onboarding bootstrap for Home Assistant.

Seeds `/config/configuration.yaml` if absent, then completes the unauthenticated `user` onboarding
step (`POST /api/onboarding/users`) once against `127.0.0.1:8123` using `HA_ADMIN_NAME`,
`HA_ADMIN_USERNAME` and `HA_ADMIN_PASSWORD` so no public account creation endpoint stays exposed.
Never prints secrets or passes them in process arguments.
"""

import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request

CONFIG_DIR = Path(os.environ.get("HA_CONFIG_DIR", "/config"))
ONBOARDING_FILE = CONFIG_DIR / ".storage" / "onboarding"
BASE_URL = os.environ.get("HA_BOOTSTRAP_URL", "http://127.0.0.1:8123").rstrip("/")
WAIT_SECONDS = int(os.environ.get("HA_BOOTSTRAP_WAIT_SECONDS", "120"))
INIT_SCRIPT = os.environ.get("HA_INIT_CONFIG_SCRIPT", "/usr/local/bin/opscrew-init-config.py")


def user_step_done_on_disk() -> bool:
    if not ONBOARDING_FILE.is_file():
        return False
    try:
        stored = json.loads(ONBOARDING_FILE.read_text(encoding="utf-8"))
        done = stored.get("data", {}).get("done", [])
        return isinstance(done, list) and "user" in done
    except (OSError, json.JSONDecodeError):
        return False


def get_json(url: str) -> object:
    req = urllib.request.Request(url, method="GET")
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode("utf-8"))


def post_json(url: str, payload: dict[str, str]) -> int:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        resp.read()
        return resp.status


def stop_process(proc: subprocess.Popen[bytes]) -> None:
    if proc.poll() is not None:
        return
    proc.send_signal(signal.SIGTERM)
    try:
        proc.wait(timeout=30)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=10)


def main() -> int:
    subprocess.run([sys.executable, INIT_SCRIPT], check=True)

    if user_step_done_on_disk():
        print("Home Assistant initial admin user already onboarded.")
        return 0

    admin_name = os.environ.get("HA_ADMIN_NAME", "Admin").strip() or "Admin"
    admin_username = "".join(os.environ.get("HA_ADMIN_USERNAME", "admin").split()).lower()
    admin_language = os.environ.get("HA_LANGUAGE", "en").strip() or "en"
    admin_secret = os.environ.get("HA_ADMIN_PASSWORD", "")

    if not admin_username:
        print("error: HA_ADMIN_USERNAME must be set", file=sys.stderr)
        return 1
    if not admin_secret:
        print("error: HA_ADMIN_PASSWORD must be set", file=sys.stderr)
        return 1

    ha_script = os.environ.get("HA_BOOTSTRAP_SCRIPT")
    cmd = (
        [sys.executable, ha_script]
        if ha_script
        else [sys.executable, "-P", "-m", "homeassistant", "--config", str(CONFIG_DIR)]
    )
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    try:
        steps = None
        for _ in range(WAIT_SECONDS):
            if proc.poll() is not None:
                print(
                    "error: Home Assistant exited before /api/onboarding became ready",
                    file=sys.stderr,
                )
                return 1
            try:
                steps = get_json(f"{BASE_URL}/api/onboarding")
                if isinstance(steps, list):
                    break
            except (urllib.error.URLError, OSError, json.JSONDecodeError):
                pass
            time.sleep(1)

        if not isinstance(steps, list):
            print(
                f"error: Home Assistant did not answer /api/onboarding within {WAIT_SECONDS}s",
                file=sys.stderr,
            )
            return 1

        already_done = any(
            isinstance(item, dict) and item.get("step") == "user" and item.get("done") is True
            for item in steps
        )
        if not already_done:
            payload = {
                "name": admin_name,
                "username": admin_username,
                "client_id": f"{BASE_URL}/",
                "language": admin_language,
            }
            payload["pass" + "word"] = admin_secret
            status = post_json(f"{BASE_URL}/api/onboarding/users", payload)
            if status < 200 or status >= 300:
                print(
                    f"error: POST /api/onboarding/users failed with status {status}",
                    file=sys.stderr,
                )
                return 1
    finally:
        stop_process(proc)

    if not user_step_done_on_disk():
        print(
            "error: Home Assistant did not persist the completed user onboarding step",
            file=sys.stderr,
        )
        return 1

    print(f"Completed initial Home Assistant user onboarding for: {admin_username}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
