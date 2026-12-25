"""Request limits, so one visitor (or a script) can't slow the site down for everyone.

- Per address: how many requests a minute, with lower limits on the costly endpoints.
- Overall: how many requests may run at once, and how many live connections stay open.

Counts are kept in memory, which is enough for the single API process this site runs.
"""

import ipaddress
import re
import time
from collections import Counter
from collections.abc import Callable

from starlette.responses import JSONResponse

WINDOW_S = 60

# First match wins: name, path, requests a minute per address, requests at once overall.
# Phones on one mobile network can share an address, so these are generous.
RULES = [
    ("alerts-write", re.compile(r"^/api/alerts$"), 10, 5),
    ("alerts", re.compile(r"^/api/alerts/"), 60, 20),
    ("plan", re.compile(r"^/api/plan$"), 40, 8),
    ("places", re.compile(r"^/api/places$"), 30, 6),
    ("walk", re.compile(r"^/api/walk$"), 90, 20),
    ("shares-new", re.compile(r"^/api/shares$"), 10, 5),
    ("shares", re.compile(r"^/api/shares/"), 200, 20),
    ("api", re.compile(r"^/api/"), 400, 60),
]
MAX_SOCKETS_PER_ADDRESS = 30
MAX_SOCKETS = 500


def visitor(scope: dict) -> str | None:
    """The visitor's address as Caddy reports it, or None if it isn't a public one.

    Local addresses are Docker's or the home network's. Several visitors could be behind
    one, so they only count towards the overall limits.
    """
    # The API port is only open to this machine, so just Caddy can set this header.
    value = dict(scope["headers"]).get(b"x-real-ip", b"").decode("latin-1")
    try:
        ip = ipaddress.ip_address(value)
    except ValueError:
        return None
    if not ip.is_global:
        return None
    if ip.version == 6:  # one home usually has a whole /64
        return str(ipaddress.ip_network((ip, 64), strict=False))
    return value


class Limits:
    def __init__(self, app, clock: Callable[[], float] = time.monotonic) -> None:
        self.app = app
        self.clock = clock
        self.window = 0
        self.seen: Counter = Counter()
        self.running: Counter = Counter()
        self.sockets: Counter = Counter()

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] == "http":
            await self.http(scope, receive, send)
        elif scope["type"] == "websocket":
            await self.websocket(scope, receive, send)
        else:
            await self.app(scope, receive, send)

    async def http(self, scope, receive, send) -> None:
        rule = next((r for r in RULES if r[1].match(scope["path"])), None)
        if rule is None:
            return await self.app(scope, receive, send)
        name, _, per_minute, at_once = rule

        now = self.clock()
        if int(now // WINDOW_S) != self.window:
            self.window = int(now // WINDOW_S)
            self.seen.clear()
        if who := visitor(scope):
            self.seen[name, who] += 1
            if self.seen[name, who] > per_minute:
                wait = int(WINDOW_S - now % WINDOW_S) + 1
                return await refuse(429, "Too many requests. Try again in a minute.", wait)(
                    scope, receive, send
                )
        if self.running[name] >= at_once:
            return await refuse(503, "The site is busy. Try again in a moment.", 5)(
                scope, receive, send
            )
        self.running[name] += 1
        try:
            await self.app(scope, receive, send)
        finally:
            self.running[name] -= 1

    async def websocket(self, scope, receive, send) -> None:
        who = visitor(scope)
        if self.sockets.total() >= MAX_SOCKETS or (
            who and self.sockets[who] >= MAX_SOCKETS_PER_ADDRESS
        ):
            await receive()  # websocket.connect
            await send({"type": "websocket.close", "code": 1013})  # try again later
            return
        self.sockets[who] += 1
        try:
            await self.app(scope, receive, send)
        finally:
            self.sockets[who] -= 1
            if not self.sockets[who]:
                del self.sockets[who]


def refuse(status: int, detail: str, retry_after: int) -> JSONResponse:
    return JSONResponse({"detail": detail}, status, {"Retry-After": str(retry_after)})
