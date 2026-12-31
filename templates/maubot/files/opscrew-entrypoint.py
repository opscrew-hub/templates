"""Writes maubot's config from the environment, then becomes maubot.

maubot reads no setting from the environment. The image's own start script copies an example config,
asks for changes by hand and stops. What this file doesn't name stays as the owner wrote it.
"""

import os
import sys

import bcrypt
from ruamel.yaml import YAML

CONFIG = "/data/config.yaml"
EXAMPLE = "/opt/maubot/example-config.yaml"


def needed(name):
    value = os.environ.get(name, "")
    if not value:
        sys.exit(f"{name} must be set.")
    return value


def hashed(password, current):
    """The password's hash: the current one while it still fits, so the file changes only with it."""
    raw = password.encode()
    if len(raw) > 72:
        sys.exit("MAUBOT_ADMIN_PASSWORD must be at most 72 bytes long.")
    if current and current.startswith("$2") and bcrypt.checkpw(raw, current.encode()):
        return current
    return bcrypt.hashpw(raw, bcrypt.gensalt()).decode()


public_url = needed("MAUBOT_PUBLIC_URL")
admin = needed("MAUBOT_ADMIN_USER")
password = needed("MAUBOT_ADMIN_PASSWORD")
if admin == "root":
    # maubot never lets `root` sign in with a password.
    sys.exit("MAUBOT_ADMIN_USER can't be root.")

os.umask(0o077)
for folder in ("plugins", "trash", "dbs"):
    os.makedirs(f"/data/{folder}", exist_ok=True)

yaml = YAML()
with open(CONFIG if os.path.exists(CONFIG) else EXAMPLE) as file:
    config = yaml.load(file)

if config["database"] == "sqlite:maubot.db":
    config["database"] = "sqlite:/data/maubot.db"
config["plugin_directories"] = {
    "upload": "/data/plugins",
    "load": ["/data/plugins"],
    "trash": "/data/trash",
}
config["plugin_databases"]["sqlite"] = "/data/dbs"
config["server"].update(
    hostname="0.0.0.0",
    port=29316,
    public_url=public_url,
    override_resource_path="/opt/maubot/frontend",
)
# One administrator, the project's own: an earlier name stops working when the setting changes.
current = (config.get("admins") or {}).get(admin)
new = hashed(password, current)
config["admins"] = {"root": "", admin: new}
if new != current:
    # Sessions never expire. They are signed with this key, so a new one ends those of the old password.
    config["server"]["unshared_secret"] = "generate"
# Opens files in an editor on the developer's own computer: no use on a server.
config["api_features"]["dev_open"] = False
# The container's log only: OpsCrew keeps and rotates it.
config["logging"]["handlers"].pop("file", None)
config["logging"]["root"]["handlers"] = ["console"]
for name in ("maubot", "mau"):
    config["logging"]["loggers"][name]["level"] = "INFO"
config["logging"]["root"]["level"] = "INFO"

with open(f"{CONFIG}.new", "w") as file:
    yaml.dump(config, file)
os.replace(f"{CONFIG}.new", CONFIG)

# The password's hash is in the config: maubot, and the plugins it runs, don't get the password.
del os.environ["MAUBOT_ADMIN_PASSWORD"]
os.chdir("/opt/maubot")
os.execvp("python3", ["python3", "-m", "maubot", "-c", CONFIG])
