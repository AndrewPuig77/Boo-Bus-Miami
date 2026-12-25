"""Share my ride, over the planner tests' tiny schedule: RA (A1, A2, XA) then RB (XB, B1, B2)."""

import json
from datetime import datetime, timedelta

import pytest
import redis
from fastapi.testclient import TestClient

from app.api import aboard, share
from app.api.main import create_app
from app.config import Settings
from tests.test_plan import STOPS, schedule  # noqa: F401


def at(hm: str) -> str:
    return f"2026-12-07T{hm}:00-05:00"


@pytest.fixture
def site(schedule, redis_url, monkeypatch):  # noqa: F811
    """The API with a clock and buses the test can move."""
    app = create_app(Settings(database_url=schedule, redis_url=redis_url, walk_router_url=""))
    with TestClient(app) as c:
        c.buses = []

        def clock(hm):
            now = datetime.fromisoformat(at(hm))
            monkeypatch.setattr(share, "utcnow", lambda: now)

        def bus(trip, a, b, hm):
            """Halfway between two stops at this time; it becomes the time now."""
            clock(hm)
            spot = {k: (STOPS[a][i] + STOPS[b][i]) / 2 for i, k in enumerate(("lat", "lon"))}
            c.buses.append(
                {"vehicle_id": trip, "gps_ts": at(hm), "trip_id": trip, "stop_id": b, **spot}
            )

        async def vehicles(*args):
            return c.buses

        monkeypatch.setattr(aboard, "current_vehicles", vehicles)
        # Redis counts expiry in real time, and these trips are on a fixed day.
        monkeypatch.setattr(share, "KEEP_AFTER_ARRIVAL", timedelta(days=36500))
        c.clock, c.bus = clock, bus
        clock("08:00")
        yield c


RIDES = [
    {"trip_id": "TA1", "board": 1, "alight": 3, "board_at": at("08:10"), "alight_at": at("08:20")},
    {"trip_id": "TB2", "board": 1, "alight": 3, "board_at": at("08:30"), "alight_at": at("08:40")},
]
MALL = {"name": "The mall", "lat": 25.8405, "lon": -80.26}


def state(ride=0, phase="to_stop"):
    return {"ride": ride, "phase": phase, "arrive_at": at("08:41")}


def start(site, **changes):
    body = {"name": " Maria ", "destination": MALL, "rides": RIDES, "arrive_at": at("08:41")}
    return site.post("/api/shares", json={**body, "state": state(), **changes})


def view(site, link):
    return site.post("/api/shares/view", json={"id": link["id"]})


def update(site, link, phase="riding", ride=0, **more):
    body = {"id": link["id"], "key": link["key"], "state": state(ride, phase), **more}
    return site.post("/api/shares/update", json=body).status_code


def test_following_the_bus(site):
    link = start(site).json()
    seen = view(site, link).json()
    assert (seen["name"], seen["phase"], seen["ride"], seen["bus"]) == ("Maria", "to_stop", 0, None)
    assert [r["route"]["short_name"] for r in seen["rides"]] == ["10", "20"]
    assert seen["arrive_at"] == at("08:41") and seen["location"] is None
    assert seen["rides"][0]["path"] is None  # not saying where they'll get on
    assert seen["rides"][1]["path"] == [1, 3]

    # Halfway from A2 to XA it should be 08:17:30; it's 5 min late. The next bus waits.
    assert update(site, link) == 204
    site.bus("TA1", "A2", "XA", "08:22")
    seen = view(site, link).json()
    assert seen["phase"] == "riding" and seen["bus"]["picked_up"] and not seen["bus"]["passed"]
    assert seen["rides"][0]["path"] == [2, 3] and not seen["tight"]
    assert seen["rides"][0]["off"]["name"] == "Stop XA"

    # The last bus is 10 min late, and so is the rider.
    assert update(site, link, ride=1) == 204
    site.bus("TB2", "B1", "B2", "08:47")
    seen = view(site, link).json()
    late = datetime.fromisoformat(seen["arrive_at"]) - datetime.fromisoformat(at("08:41"))
    assert abs(late - timedelta(minutes=9.5)) < timedelta(seconds=40)
    assert seen["rides"][0]["path"] is None and seen["rides"][0]["off"] is None  # behind them


def test_a_late_bus_can_miss_the_next(site):
    link = start(site, state=state(phase="riding")).json()
    site.bus("TA1", "A2", "XA", "08:35")
    assert view(site, link).json()["tight"]


def test_where_they_got_on_and_where_they_are_going_can_stay_private(site):
    link = start(site, destination=None, name=None, state=state(phase="riding")).json()
    site.bus("TA1", "A1", "A2", "08:12")
    text = view(site, link).text
    seen = json.loads(text)
    assert seen["bus"] and seen["destination"] is None and seen["name"] is None
    assert all(r["path"] is None and r["off"] is None for r in seen["rides"])
    assert "Stop " not in text and "mall" not in text
    assert link["key"] not in text and "board" not in text


def test_location_only_while_it_is_on(site):
    link = start(site).json()
    spot = {"lat": 25.8, "lon": -80.3, "accuracy": 12, "age_s": 5}
    assert update(site, link, location=spot) == 204
    assert view(site, link).json()["location"] is None  # not turned on
    assert update(site, link, location=spot, locating=True) == 204
    assert view(site, link).json()["location"] == spot
    site.clock("08:04")  # the phone was locked: the same spot, now old
    assert update(site, link, locating=True) == 204
    assert view(site, link).json()["location"]["age_s"] == 245
    assert update(site, link) == 204  # turned off
    assert view(site, link).json()["location"] is None
    assert update(site, link, location=spot, locating=True) == 204
    assert update(site, link, "arrived", location=spot, locating=True) == 204
    seen = view(site, link).json()
    assert seen["phase"] == "arrived" and seen["location"] is None and seen["bus"] is None


def test_stopping(site, redis_url):
    link = start(site).json()
    assert update(site, {**link, "key": "guess"}) == 404
    assert site.post("/api/shares/stop", json={**link, "key": "guess"}).status_code == 404
    assert view(site, link).status_code == 200
    assert site.post("/api/shares/stop", json=link).status_code == 204
    assert view(site, link).status_code == 404
    # A last update still on its way doesn't bring it back.
    assert update(site, link) == 404
    with redis.Redis.from_url(redis_url) as r:
        assert not r.keys("share:*")


def test_it_ends_by_itself(site, redis_url):
    link = start(site).json()
    with redis.Redis.from_url(redis_url, decode_responses=True) as r:
        [key] = r.keys("share:*")
        assert r.ttl(key) > 7200
        assert link["key"] not in str(r.hgetall(key))
        update(site, link, "arrived")
        assert 0 < r.ttl(key) <= share.KEEP_ARRIVED_S
        update(site, link, "last_walk", ride=1)  # "Not there yet"
        assert r.ttl(key) > 7200


@pytest.mark.parametrize(
    ("wrong", "status"),
    [
        ({"rides": [{**RIDES[0], "trip_id": "nope"}]}, 404),
        ({"rides": [{**RIDES[0], "alight": 9}]}, 404),
        ({"rides": [{**RIDES[0], "board": 3, "alight": 1}]}, 422),
        ({"rides": []}, 422),
        ({"state": state(ride=2)}, 422),
        ({"arrive_at": "2026-12-09T08:00:00-05:00"}, 422),
        ({"arrive_at": "2026-12-07T08:41:00"}, 422),
        ({"name": "x" * 31}, 422),
    ],
)
def test_refused(site, wrong, status):
    assert start(site, **wrong).status_code == status


def test_a_link_is_never_made_already_expired(site, monkeypatch):
    monkeypatch.setattr(share, "KEEP_AFTER_ARRIVAL", timedelta(minutes=90))
    site.clock("10:10")  # the trip should end at 8:41
    assert start(site).status_code == 201
    site.clock("10:11")
    assert start(site).status_code == 422
