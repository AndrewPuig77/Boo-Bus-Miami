"""Staying reachable: people who leave are noticed, and the worker is back soon after an outage."""

import asyncio
from types import SimpleNamespace

import httpx
import pytest

from app.api import live
from app.worker import main as worker
from app.worker.swiftly import SwiftlyError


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


async def waits(monkeypatch, error, polls=8):
    """How long the worker waits after each of several failures in a row."""
    slept = []

    async def sleep(seconds):
        slept.append(round(seconds))
        if len(slept) == polls:
            raise asyncio.CancelledError

    async def poll():
        raise error

    async def ignore(*args):
        return 0

    monkeypatch.setattr(worker, "asyncio", SimpleNamespace(sleep=sleep))
    ingestor = object.__new__(worker.Ingestor)
    ingestor.store = SimpleNamespace(record_run=ignore)
    ingestor.cache = SimpleNamespace(set_feed_status=ignore)
    with pytest.raises(asyncio.CancelledError):
        await ingestor.run_every("feed", 15, poll)
    return slept


@pytest.mark.anyio
@pytest.mark.parametrize("error", [httpx.ConnectError("no route"), httpx.ConnectTimeout("")])
async def test_without_a_connection_the_worker_keeps_trying(monkeypatch, error):
    assert await waits(monkeypatch, error) == [30] * 8


@pytest.mark.anyio
async def test_a_failing_provider_is_given_time(monkeypatch):
    slept = await waits(monkeypatch, SwiftlyError(500, "broken"))
    assert slept == [30, 60, 120, 240, 300, 300, 300, 300]
