"""Gives Paperless-ngx the visitor's address, by which it limits sign-ins and API tokens.

Loaded with PAPERLESS_APPS (https://docs.paperless-ngx.com/configuration/#PAPERLESS_APPS). OpsCrew's
edge sets X-Forwarded-For to the visitor's address and drops what a visitor sent; on a server
kamal-proxy then adds the edge's own. The user's own proxy in front must set the header too: when it
only adds to it, what a visitor with a private address sent is still there. From the right, this
takes the first address that isn't a private one, and the last one when all are. Without the header
the connecting address stays, so no request is ever refused for it. Paperless-ngx's own settings for
this can't: they fail a sign-in when the header is missing or names fewer proxies than set.
"""

from ipaddress import ip_address

from asgiref.sync import iscoroutinefunction
from django.apps import AppConfig
from django.conf import settings
from django.utils.decorators import sync_and_async_middleware


class VisitorConfig(AppConfig):
    name = "opscrew_visitor"

    def ready(self):
        settings.MIDDLEWARE.insert(0, "opscrew_visitor.visitor_address")


def parse(text):
    address = ip_address(text.strip())
    return getattr(address, "ipv4_mapped", None) or address


def read_address(meta):
    try:
        address = parse(meta.get("REMOTE_ADDR", ""))
        for entry in reversed(meta.get("HTTP_X_FORWARDED_FOR", "").split(",")):
            if address.is_global:
                break
            address = parse(entry)
            meta["REMOTE_ADDR"] = str(address)
    except ValueError:
        pass


@sync_and_async_middleware
def visitor_address(get_response):
    if iscoroutinefunction(get_response):

        async def middleware(request):
            read_address(request.META)
            return await get_response(request)

    else:

        def middleware(request):
            read_address(request.META)
            return get_response(request)

    return middleware
