"""Staying reachable: people who leave are noticed."""

import asyncio
from types import SimpleNamespace

import pytest

from app.api import live


class NoVehicles:
    async def hgetall(self, key):
        return {}


class Browser:
    """One open page, as the server sees it."""

    def __init__(self, broadcaster):
        state = SimpleNamespace(
            broadcaster=broadcaster,
            redis=NoVehicles(),
            settings=SimpleNamespace(vehicle_max_age_s=600),
        )
        self.app = SimpleNamespace(state=state)
        self.sent = []
        self.closed = None
        self.leaves = asyncio.Event()

    async def accept(self):
        pass

    async def send_text(self, text):
        self.sent.append(text)

    async def close(self, code):
        self.closed = code

    async def receive(self):
        await self.leaves.wait()
        return {"type": "websocket.disconnect"}


async def opened(broadcaster):
    browser = Browser(broadcaster)
    task = asyncio.create_task(live.vehicles_ws(browser))
    async with asyncio.timeout(1):
        while not browser.sent:
            await asyncio.sleep(0)
    return browser, task


@pytest.mark.anyio
async def test_someone_leaving_is_noticed_without_waiting_for_an_update():
    broadcaster = live.Broadcaster(None)
    browser, task = await opened(broadcaster)
    browser.leaves.set()
    await asyncio.wait_for(task, 1)
    assert not broadcaster.clients
    assert browser.closed is None  # nothing left to close


@pytest.mark.anyio
async def test_leaving_with_updates_still_waiting():
    broadcaster = live.Broadcaster(None)
    browser, task = await opened(broadcaster)
    for n in range(live.CLIENT_QUEUE_SIZE):
        broadcaster.broadcast(str(n))
    browser.leaves.set()
    await asyncio.wait_for(task, 1)
    assert not broadcaster.clients


@pytest.mark.anyio
async def test_a_browser_that_falls_behind_is_told_to_reconnect():
    broadcaster = live.Broadcaster(None)
    browser, task = await opened(broadcaster)
    for n in range(live.CLIENT_QUEUE_SIZE + 1):
        broadcaster.broadcast(str(n))
    await asyncio.wait_for(task, 1)
    assert browser.closed == 1013
    assert not broadcaster.clients
