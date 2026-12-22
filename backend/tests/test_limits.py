"""Request limits: per visitor, overall, and on live connections."""

import asyncio

import pytest

from app.api import limits
from app.api.limits import Limits, visitor

HOME = "8.8.8.8"


def scope(path="/api/plan", ip=HOME, kind="http"):
    return {"type": kind, "path": path, "method": "GET", "headers": [(b"x-real-ip", ip.encode())]}


async def ok(scope, receive, send):
    await send({"type": "http.response.start", "status": 200, "headers": []})


async def call(app, s):
    sent = []

    async def send(message):
        sent.append(message)

    async def receive():
        return {"type": "websocket.connect"}

    await app(s, receive, send)
    return sent[0]


@pytest.mark.parametrize(
    ("ip", "expected"),
    [
        (HOME, HOME),
        ("2607:f8b0:4008:80a::200e", "2607:f8b0:4008:80a::/64"),
        ("172.18.0.1", None),
        ("127.0.0.1", None),
        ("nonsense", None),
        ("", None),
    ],
)
def test_visitor(ip, expected):
    assert visitor(scope(ip=ip)) == expected


@pytest.mark.anyio
async def test_one_visitor_is_limited_and_others_are_not():
    now = [0.0]
    app = Limits(ok, clock=lambda: now[0])
    statuses = [(await call(app, scope()))["status"] for _ in range(41)]
    assert statuses == [200] * 40 + [429]
    assert (await call(app, scope(ip="1.1.1.1")))["status"] == 200
    # Other pages still work for the same visitor, and the limit lifts after a minute.
    assert (await call(app, scope("/api/routes")))["status"] == 200
    now[0] = 60
    assert (await call(app, scope()))["status"] == 200


@pytest.mark.anyio
async def test_unknown_addresses_are_not_counted_as_one_visitor():
    app = Limits(ok)
    assert {(await call(app, scope(ip="172.18.0.1")))["status"] for _ in range(100)} == {200}


@pytest.mark.anyio
async def test_busy_site_refuses_quickly_and_recovers():
    release = asyncio.Event()

    async def slow(s, receive, send):
        await release.wait()
        await ok(s, receive, send)

    app = Limits(slow)
    waiting = [asyncio.create_task(call(app, scope(ip="172.18.0.1"))) for _ in range(8)]
    await asyncio.sleep(0)
    refused = await call(app, scope(ip="172.18.0.1"))
    assert refused["status"] == 503 and (b"retry-after", b"5") in refused["headers"]
    release.set()
    assert {r["status"] for r in await asyncio.gather(*waiting)} == {200}
    assert (await call(app, scope()))["status"] == 200


@pytest.mark.anyio
async def test_live_connections_are_capped(monkeypatch):
    monkeypatch.setattr(limits, "MAX_SOCKETS_PER_ADDRESS", 1)
    release = asyncio.Event()

    async def stay(s, receive, send):
        await send({"type": "websocket.accept"})
        await release.wait()

    app = Limits(stay)
    s = scope("/ws/vehicles", kind="websocket")
    first = asyncio.create_task(call(app, s))
    await asyncio.sleep(0)
    assert (await call(app, s))["type"] == "websocket.close"
    release.set()
    assert (await first)["type"] == "websocket.accept"
    assert not app.sockets
