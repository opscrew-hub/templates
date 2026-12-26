# The administrator's account exists before the site opens.
#
#   (at build)  Changes Open WebUI's start: it ends when the database has no account. A build stops if
#               that code has changed.
#   release     Called by opscrew-release.sh: closes sign-up and makes the account, once.
import sys

MAIN = "/app/backend/open_webui/main.py"
BEFORE = "    if SAFE_MODE:\n        await Functions.deactivate_all_functions()\n"
CHANGE = """    if not await Users.has_users():
        raise RuntimeError("OpsCrew: the database has no account, so the site stays closed. Deploy again.")

"""


async def release():
    from open_webui.env import WEBUI_ADMIN_EMAIL, WEBUI_ADMIN_NAME, WEBUI_ADMIN_PASSWORD
    from open_webui.models.config import Config
    from open_webui.models.users import Users
    from open_webui.utils.auth import create_admin_user

    if await Users.has_users():
        return
    await Config.upsert({"ui.enable_signup": False})
    # Open WebUI's own messages here can hold the email address and the password's hash.
    logging.disable(logging.CRITICAL)
    if not await create_admin_user(WEBUI_ADMIN_EMAIL, WEBUI_ADMIN_PASSWORD, WEBUI_ADMIN_NAME):
        sys.exit(
            "OpsCrew: the administrator's account couldn't be made, so the site stays closed. "
            "Check WEBUI_ADMIN_EMAIL, WEBUI_ADMIN_NAME and WEBUI_ADMIN_PASSWORD, then deploy again."
        )


if sys.argv[1:] == ["release"]:
    import asyncio
    import logging

    asyncio.run(release())
else:
    with open(MAIN, encoding="utf-8") as file:
        source = file.read()
    if source.count(BEFORE) != 1:
        sys.exit("Open WebUI's start has changed: check opscrew-admin.py against it.")
    with open(MAIN, "w", encoding="utf-8") as file:
        file.write(source.replace(BEFORE, CHANGE + BEFORE))
