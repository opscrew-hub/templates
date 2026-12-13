#!/usr/bin/env python3
"""Seed an initial reverse-proxy-ready `/config/configuration.yaml` if absent.

Home Assistant rejects X-Forwarded-For headers with HTTP 400 unless `http.use_x_forwarded_for`
and `http.trusted_proxies` are configured (`homeassistant/components/http/forwarded.py`).
Existing user configuration files are never overwritten.
"""

import os
from pathlib import Path

CONFIG_DIR = Path(os.environ.get("HA_CONFIG_DIR", "/config"))

INITIAL_CONFIG = """# Loads default set of integrations. Do not remove.
default_config:

# Trust OpsCrew's reverse proxy on loopback and private container bridge networks.
http:
  use_x_forwarded_for: true
  trusted_proxies:
    - 127.0.0.1
    - ::1
    - 10.0.0.0/8
    - 172.16.0.0/12
    - 192.168.0.0/16

# Load frontend themes from the themes folder
frontend:
  themes: !include_dir_merge_named themes

automation: !include automations.yaml
script: !include scripts.yaml
scene: !include scenes.yaml
"""


def ensure_initial_config(config_dir: Path = CONFIG_DIR) -> None:
    config_dir.mkdir(parents=True, exist_ok=True)
    config_file = config_dir / "configuration.yaml"
    if not config_file.exists():
        config_file.write_text(INITIAL_CONFIG, encoding="utf-8")

    automations = config_dir / "automations.yaml"
    if not automations.exists():
        automations.write_text("[]\n", encoding="utf-8")

    for name in ("scripts.yaml", "scenes.yaml"):
        target = config_dir / name
        if not target.exists():
            target.write_text("", encoding="utf-8")

    # Create secrets.yaml atomically with mode 0600 so it is never world-readable, without
    # overwriting an existing user file.
    secrets_file = config_dir / "secrets.yaml"
    try:
        fd = os.open(secrets_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        pass
    else:
        try:
            if hasattr(os, "fchmod"):
                os.fchmod(fd, 0o600)
        finally:
            os.close(fd)


if __name__ == "__main__":
    ensure_initial_config()
