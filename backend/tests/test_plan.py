"""Trip planner over a tiny schedule.

Route RA runs A1 → A2 → XA. Route RB starts at XB, 100 m north of XA, and runs to B2.
Route RC goes A1 → C1 → B2 directly but slowly. From A1 to B2 on Monday 2026-12-07 at
08:00, RA then RB (arriving 08:40) beats RC (09:00). The 08:21 RB leaves before you
could walk over from RA's 08:20 arrival, so the plan uses the 08:30.
"""

import json
from datetime import UTC, datetime, timedelta

import httpx
import psycopg
import pytest
import redis
from fastapi.testclient import TestClient

from app.api import plan
from app.api.main import create_app
from app.config import Settings
from app.gtfs.loader import load_gtfs
from app.worker.live_cache import LATEST_KEY
from tests.test_gtfs_loader import make_zip

STOPS = {
    **{f"Z{i}": (25.70, -80.30 + i * 0.02) for i in range(5)},
    "A1": (25.8000, -80.3000),
    "A2": (25.8000, -80.2800),
    "XA": (25.8000, -80.2600),
    "XB": (25.8009, -80.2600),
    "B1": (25.8200, -80.2600),
    "B2": (25.8400, -80.2600),
    "C1": (25.8300, -80.2900),
}
TRIPS = {
    **{f"TZ{i}": (f"RZ{i}", [(f"Z{i}", f"08:{i}1"), (f"Z{i + 1}", f"08:{i}7")]) for i in range(4)},
    "TA1": ("RA", [("A1", "08:10"), ("A2", "08:15"), ("XA", "08:20")]),
    "TB1": ("RB", [("XB", "08:21"), ("B1", "08:26"), ("B2", "08:31")]),
    "TB2": ("RB", [("XB", "08:30"), ("B1", "08:35"), ("B2", "08:40")]),
    "TC1": ("RC", [("A1", "08:15"), ("C1", "08:40"), ("B2", "09:00")]),
}
FILES = {
    "routes.txt": "route_id,route_short_name,route_long_name,route_type\n"
    "RA,10,AY,3\nRB,20,BEE,3\nRC,30,SEA,3\n"
    + "".join(f"RZ{i},Z{i},Link,{1 if i == 1 else 3}\n" for i in range(4)),
    "stops.txt": "stop_id,stop_name,stop_lat,stop_lon,wheelchair_boarding\n"
    + "".join(
        f"{s},Stop {s},{lat},{lon},{0 if s == 'XB' else 1}\n" for s, (lat, lon) in STOPS.items()
    ),
    "trips.txt": "route_id,service_id,trip_id,direction_id,trip_headsign,"
    "shape_id,wheelchair_accessible\n"
    + "".join(
        f"{r},WK,{t},0,To {stops[-1][0]},SH1,{2 if t == 'TZ1' else 1}\n"
        for t, (r, stops) in TRIPS.items()
    ),
    "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"
    + "".join(
        f"{t},{hm}:00,{hm}:00,{s},{i + 1}\n"
        for t, (_, stops) in TRIPS.items()
        for i, (s, hm) in enumerate(stops)
    ),
    "shapes.txt": "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n"
    "SH1,25.80,-80.31,1\nSH1,25.84,-80.25,2\n",
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,"
    "start_date,end_date\nWK,1,1,1,1,1,0,0,20261101,20261231\n",
}
START = {"from_lat": 25.8005, "from_lon": -80.3000}  # about 55 m from A1
END = {"to_lat": 25.8405, "to_lon": -80.2600}  # about 55 m from B2


@pytest.fixture(scope="module")
def schedule(dsn):
    load_gtfs(make_zip(FILES), "test://plan", dsn)
    return dsn


@pytest.fixture
def client(schedule, redis_url, monkeypatch):
    now = datetime.fromisoformat("2026-12-07T08:00:00-05:00")
    monkeypatch.setattr(plan, "utcnow", lambda: now)
    app = create_app(Settings(database_url=schedule, redis_url=redis_url))
    with TestClient(app) as c:
        yield c


def test_plan_with_a_transfer(client):
    body = client.get("/api/plan", params={**START, **END}).json()
    assert body["note"] is None
    assert body["mode"] == "down"  # no worker has reported
    first, second = body["options"]

    assert first["transfers"] == 1
    assert [leg["type"] for leg in first["legs"]] == ["walk", "bus", "walk", "bus", "walk"]
    _, ride1, change, ride2, _ = first["legs"]
    assert ride1["route"]["short_name"] == "10"
    assert (ride1["board"]["stop_id"], ride1["alight"]["stop_id"]) == ("A1", "XA")
    assert ride1["board"]["at"] == "2026-12-07T08:10:00-05:00"
    assert change["transfer"] and change["to"]["stop_id"] == "XB"
    assert 90 <= change["distance_m"] <= 110
    assert ride2["trip_id"] == "TB2"  # the 08:21 leaves too soon to catch
    assert ride2["alight"]["at"] == "2026-12-07T08:40:00-05:00"
    assert ride2["stops"] == 2 and len(ride2["path"]) == 3
    assert ride2["live"]["status"] == "unknown"
    assert ride2["record"] is None  # no history yet
    assert first["arrive_at"] < second["arrive_at"]

    assert second["transfers"] == 0
    direct = second["legs"][1]
    assert direct["route"]["short_name"] == "30"
    assert direct["headsign"] == "To B2"
    assert (direct["route_type"], direct["last_stop"]) == (3, "Stop B2")
    assert direct["alight"]["at"] == "2026-12-07T09:00:00-05:00"
    assert second["leave_at"] < direct["board"]["at"]  # leave home before the bus comes


def test_plan_notes(client):
    near = client.get("/api/plan", params={**START, "to_lat": 25.8010, "to_lon": -80.2990}).json()
    assert near["note"] == "walk" and near["options"] == []
    nowhere = client.get("/api/plan", params={**START, "to_lat": 25.95, "to_lon": -80.10}).json()
    assert nowhere["note"] == "no_stops_near_end"
    assert client.get("/api/plan", params={**START, "to_lat": 95, "to_lon": 0}).status_code == 422


def test_places(client, monkeypatch):
    calls = []

    def nominatim(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if request.url.params["q"] == "broken":
            return httpx.Response(500)
        return httpx.Response(
            200,
            json=[
                {
                    "name": "Dolphin Mall",
                    "display_name": "Dolphin Mall, 11401, NW 12th St, Sweetwater, "
                    "Miami-Dade County, Florida, 33172, United States",
                    "lat": "25.7889",
                    "lon": "-80.3816",
                }
            ],
        )

    monkeypatch.setattr(plan, "geocoder_transport", httpx.MockTransport(nominatim))
    monkeypatch.setattr(plan, "LOOKUP_GAP_S", 0)

    [place] = client.get("/api/places", params={"q": "dolphin mall"}).json()
    assert place == {
        "name": "Dolphin Mall",
        "address": "11401 NW 12th St, Sweetwater",
        "lat": 25.7889,
        "lon": -80.3816,
    }
    assert calls[0].headers["user-agent"].startswith("ghost-bus-miami")
    assert calls[0].url.params["bounded"] == "1"
    # Same search again (any case or spacing) comes from the cache.
    client.get("/api/places", params={"q": "  Dolphin   MALL"})
    assert len(calls) == 1

    assert client.get("/api/places", params={"q": "broken"}).status_code == 502
    assert client.get("/api/places", params={"q": "ab"}).status_code == 422


def test_plan_live_states(client, redis_url, monkeypatch):
    r = redis.Redis.from_url(redis_url, decode_responses=True)
    real_now = datetime.now(UTC).isoformat()
    r.hset("feed:gtfs-rt-vehicle-positions:status", mapping={"last_ok": real_now})
    for vehicle, trip, route in (("1", "TA1", "RA"), ("2", "TB1", "RB")):
        bus = {"vehicle_id": vehicle, "gps_ts": real_now, "trip_id": trip, "route_id": route}
        r.hset(LATEST_KEY, vehicle, json.dumps(bus))
    r.close()

    def states(body):
        return {
            leg["route"]["short_name"]: leg["live"]["status"]
            for o in body["options"]
            for leg in o["legs"]
            if leg["type"] == "bus"
        }

    body = client.get("/api/plan", params={**START, **END}).json()
    assert body["mode"] == "live"
    # RA's bus is out; RB has buses out but not yet this trip's; RC never reports at all.
    live = body["options"][0]["legs"][1]["live"]
    assert live["gps_age_s"] is not None and live["gps_age_s"] >= 0
    assert states(body) == {"10": "tracking", "20": "scheduled", "30": "untracked"}

    monkeypatch.setattr(plan, "NOT_TRACKING_WITHIN", timedelta(hours=1))
    body = client.get("/api/plan", params={**START, **END}).json()
    assert states(body)["20"] == "not_tracking"


def test_total_walking_limit(client):
    params = {**START, **END}
    # Two short walks fit in three minutes, but the extra transfer walk does not.
    options = client.get("/api/plan", params={**params, "max_walk_s": 180}).json()["options"]
    assert [o["transfers"] for o in options] == [0]
    assert client.get("/api/plan", params={**params, "max_walk_s": 0}).json()["options"] == []
    assert client.get("/api/plan", params={**params, "max_walk_s": -1}).status_code == 422


def test_four_rides(client):
    params = {"from_lat": 25.70, "from_lon": -80.30, "to_lat": 25.70, "to_lon": -80.22}
    options = client.get("/api/plan", params={**params, "max_walk_s": 0}).json()["options"]
    assert len(options) == 1
    option = options[0]
    assert option["transfers"] == 3 and option["walk_s"] == 0
    assert [leg["route_type"] for leg in option["legs"] if leg["type"] == "bus"] == [3, 1, 3, 3]


def test_comparable_stop_history(schedule):
    target = datetime.fromisoformat("2026-12-07T08:10:00-05:00")
    with psycopg.connect(schedule) as conn:
        conn.execute("CREATE TEMP TABLE stop_arrivals (LIKE public.stop_arrivals)")
        for days, minutes, direction, delay in (
            (7, 0, 0, 30),
            (14, 60, 0, 40),
            (7, 61, 0, 50),
            (6, 0, 0, 60),
            (7, 0, 1, 70),
            (98, 0, 0, 80),
            (0, 0, 0, 90),
        ):
            at = target - timedelta(days=days) + timedelta(minutes=minutes)
            conn.execute(
                """INSERT INTO stop_arrivals
                (service_date, trip_id, stop_sequence, stop_id, route_id, direction_id,
                 scheduled_at, observed_at, delay_s)
                VALUES (%s, 'T', 1, 'S', 'R', %s, %s, %s, %s)""",
                (at.date(), direction, at, at + timedelta(seconds=delay), delay),
            )
        rows = conn.execute(
            plan.STOP_HISTORY,
            {
                "routes": ["R"],
                "dirs": [0],
                "stops": ["S"],
                "times": [target],
                "since": target.date() - timedelta(days=90),
                "now": target,
            },
        ).fetchall()
        assert rows == [(1, [30, 40])]


def test_access_and_transit_filters(client):
    def options(start="A1", end="B2", **filters):
        params = dict(
            from_lat=STOPS[start][0],
            from_lon=STOPS[start][1],
            to_lat=STOPS[end][0],
            to_lon=STOPS[end][1],
            **filters,
        )
        return client.get("/api/plan", params=params).json()["options"]

    assert len(options(transit="bus")) == 2
    assert not options(transit="metro")
    (direct,) = options(accessible=True, transit="bus")
    ride = direct["legs"][1]
    assert ride["trip_id"] == "TC1"
    assert ride["wheelchair"] and ride["board"]["wheelchair"] and ride["alight"]["wheelchair"]
    assert options("Z1", "Z2", transit="metro")
    assert not options("Z1", "Z2", transit="metro", accessible=True)
    assert not options("Z0", "Z4", transit="bus")
