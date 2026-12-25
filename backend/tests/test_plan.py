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

from app.api import aboard, live, places, plan, trip_record, trip_search, trips, walking
from app.api.disruptions import not_moving, stationary_bus
from app.api.main import create_app
from app.config import Settings
from app.detection.geometry import Path
from app.gtfs.loader import load_gtfs
from app.worker.live_cache import LATEST_KEY, ping_json
from app.worker.parse import VehiclePing
from tests.test_gtfs_loader import make_zip

STOPS = {
    **{f"Z{i}": (25.70, -80.30 + i * 0.02) for i in range(5)},
    **{f"N{i}": (25.60, -80.30 + i * 0.02) for i in range(1, 4)},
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
    # Monday's last trips, early on Tuesday morning.
    "TN": ("RN", [("N1", "27:00"), ("N2", "27:10"), ("N3", "27:20")]),
    "TD": ("RN", [("N1", "28:30"), ("N2", "28:40"), ("N3", "28:50")]),
    "TA1": ("RA", [("A1", "08:10"), ("A2", "08:15"), ("XA", "08:20")]),
    "TB1": ("RB", [("XB", "08:21"), ("B1", "08:26"), ("B2", "08:31")]),
    "TB2": ("RB", [("XB", "08:30"), ("B1", "08:35"), ("B2", "08:40")]),
    "TCshort": ("RC", [("A1", "08:20"), ("C1", "08:45")]),
    "TC2": ("RC", [("A1", "08:35"), ("C1", "09:00"), ("B2", "09:20")]),
    "TCback": ("RC", [("C1", "08:50"), ("A1", "09:15")]),
    "TC1": ("RC", [("A1", "08:15"), ("C1", "08:40"), ("B2", "09:00")]),
}
FILES = {
    "routes.txt": "route_id,route_short_name,route_long_name,route_type\n"
    "RA,10,AY,3\nRB,20,BEE,3\nRC,30,SEA,3\nRN,40,NIGHT,3\n"
    + "".join(f"RZ{i},Z{i},Link,{1 if i == 1 else 3}\n" for i in range(4)),
    "stops.txt": "stop_id,stop_name,stop_lat,stop_lon,wheelchair_boarding\n"
    + "".join(
        f"{s},Stop {s},{lat},{lon},{0 if s == 'XB' else 1}\n" for s, (lat, lon) in STOPS.items()
    ),
    "trips.txt": "route_id,service_id,trip_id,direction_id,trip_headsign,"
    "shape_id,wheelchair_accessible\n"
    + "".join(
        f"{r},WK,{t},{int(t == 'TCback')},To {stops[-1][0]},SH1,{2 if t in ('TZ1', 'TC2') else 1}\n"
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
    app = create_app(Settings(database_url=schedule, redis_url=redis_url, walk_router_url=""))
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
    assert direct["next_departure_gap_s"] == 20 * 60  # skip the short turn
    assert ride2["next_departure_gap_s"] is None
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

    monkeypatch.setattr(places, "transport", httpx.MockTransport(nominatim))
    monkeypatch.setattr(places, "LOOKUP_GAP_S", 0)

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

    monkeypatch.setattr(trip_record, "NOT_TRACKING_WITHIN", timedelta(hours=1))
    body = client.get("/api/plan", params={**START, **END}).json()
    assert states(body)["20"] == "not_tracking"


def test_walking_speed(client):
    def first(speed):
        params = {**START, **END, "walk_speed": speed}
        return client.get("/api/plan", params=params).json()["options"][0]

    slow, normal, fast = first("slow"), first("normal"), first("fast")
    assert slow["walk_s"] > normal["walk_s"] > fast["walk_s"]
    # Every walk is slower: to the stop, between buses, and to the door.
    for a, b in zip(slow["legs"], normal["legs"], strict=True):
        if a["type"] == "walk":
            assert a["duration_s"] == pytest.approx(b["duration_s"] * 1.5, abs=2)
    assert slow["leave_at"] < normal["leave_at"]  # so there's time to reach the stop
    for option in client.get("/api/plan", params={**START, **END, "walk_speed": "slow"}).json()[
        "options"
    ]:
        on_foot = [leg["duration_s"] for leg in option["legs"] if leg["type"] == "walk"]
        assert option["walk_s"] == sum(on_foot)
    params = {**START, **END, "walk_speed": "running"}
    assert client.get("/api/plan", params=params).status_code == 422


def test_more_time_to_change(client):
    # Z0 to Z2 changes at Z1 with four minutes between buses.
    params = {"from_lat": 25.70, "from_lon": -80.30, "to_lat": 25.70, "to_lon": -80.26}
    [option] = client.get("/api/plan", params=params).json()["options"]
    assert option["transfers"] == 1
    roomy = {**params, "roomy_transfers": True}
    assert client.get("/api/plan", params=roomy).json()["options"] == []
    # Changes with enough time stay, and so do trips without any.
    kept = client.get("/api/plan", params={**START, **END, "roomy_transfers": True}).json()
    assert [o["transfers"] for o in kept["options"]] == [1, 0]
    # The same goes for longer trips, searched another way.
    far = {**params, "to_lon": -80.22, "max_walk_s": 0}
    assert client.get("/api/plan", params=far).json()["options"]
    assert client.get("/api/plan", params={**far, "roomy_transfers": True}).json()["options"] == []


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
            trip_record.STOP_HISTORY,
            {
                "routes": ["R"],
                "dirs": [0],
                "stops": ["S"],
                "times": [target],
                "since": target.date() - timedelta(days=90),
                "now": target,
                "unusual_days": [],
                "unusual_dows": [],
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
    assert ride["next_departure_gap_s"] is None
    assert ride["wheelchair"] and ride["board"]["wheelchair"] and ride["alight"]["wheelchair"]
    assert options("Z1", "Z2", transit="metro")
    assert not options("Z1", "Z2", transit="metro", accessible=True)
    assert not options("Z0", "Z4", transit="bus")


def test_cancellation_and_reinstatement(client, schedule):
    def direct():
        body = client.get("/api/plan", params={**START, **END}).json()
        return next(o["legs"][1] for o in body["options"] if not o["transfers"])

    with psycopg.connect(schedule, autocommit=True) as conn:
        try:
            conn.execute("""
                INSERT INTO trip_status (service_date, trip_id, status, first_seen_at, last_seen_at)
                VALUES ('2026-12-07', 'TC1', 'canceled', now(), now())
            """)
            assert direct()["trip_id"] == "TC2"
            conn.execute("UPDATE trip_status SET status='scheduled' WHERE trip_id='TC1'")
            assert direct()["trip_id"] == "TC1"
            conn.execute(
                "UPDATE trip_status SET trip_id='TC2', status='canceled' WHERE trip_id='TC1'"
            )
            assert direct()["next_departure_gap_s"] is None
        finally:
            conn.execute("DELETE FROM trip_status WHERE trip_id IN ('TC1','TC2')")


def test_possible_ghost_needs_live_route_and_missing_trip(client, redis_url, monkeypatch):
    now = datetime.fromisoformat("2026-12-07T08:15:00-05:00")
    monkeypatch.setattr(plan, "utcnow", lambda: now)
    params = dict(
        from_lat=STOPS["A2"][0],
        from_lon=STOPS["A2"][1],
        to_lat=STOPS["XA"][0],
        to_lon=STOPS["XA"][1],
    )

    def warning():
        leg = client.get("/api/plan", params=params).json()["options"][0]["legs"][1]
        return leg["live"].get("possible_no_show", False)

    async def vehicles(*args):
        return [bus]

    bus = {"vehicle_id": "1", "gps_ts": now.isoformat(), "trip_id": "other", "route_id": "RA"}
    monkeypatch.setattr(trip_record, "current_vehicles", vehicles)
    assert not warning()
    with redis.Redis.from_url(redis_url) as cache:
        cache.hset(
            "feed:gtfs-rt-vehicle-positions:status",
            mapping={"last_ok": datetime.now(UTC).isoformat()},
        )
        assert warning()
        bus["trip_id"] = "TA1"
        assert not warning()


def test_stationary_bus_requires_continuous_live_positions():
    now = datetime.fromisoformat("2026-12-07T08:30:00-05:00")
    start = now - timedelta(minutes=40)
    bus = {"gps_ts": now.isoformat(), "lat": 25.8, "lon": -80.3}
    points = [
        {"gps_ts": now - timedelta(minutes=m), "lat": 25.8001, "lon": -80.3} for m in range(31)
    ]
    assert stationary_bus(bus, points, now, start, [])
    assert not stationary_bus(bus, points[:-1], now, start, [])
    assert not stationary_bus(bus, points[3:], now, start, [])
    assert not stationary_bus(bus, points, now + timedelta(seconds=91), start, [])
    assert not stationary_bus(bus, points, now, now - timedelta(minutes=8), [])
    hold = (now - timedelta(minutes=4), now + timedelta(minutes=1))
    assert not stationary_bus(bus, points, now, start, [hold])
    points[4]["lat"] = 25.801
    assert not stationary_bus(bus, points, now, start, [])
    assert not stationary_bus({**bus, "lon": -80.31}, points, now, start, [])


def test_not_moving_only_counts_mid_route():
    now = datetime.fromisoformat("2026-12-07T08:30:00-05:00")
    start = now - timedelta(minutes=25)
    bus = {"gps_ts": now.isoformat(), "lat": 25.8, "lon": -80.3}
    points = [{"gps_ts": now - timedelta(minutes=m), "lat": 25.8, "lon": -80.3} for m in range(17)]
    ends = [[25.7, -80.3], [25.9, -80.3]]
    assert not_moving(bus, points, now, start, [], ends)
    assert not stationary_bus(bus, points, now, start, [])  # too soon to call it a ghost
    assert not not_moving(bus, points[:15], now, start, [], ends)
    assert not not_moving(bus, points, now, start, [], [[25.8005, -80.3], ends[1]])


def test_live_positions_carry_the_stop_number():
    # Without it a bus that recovered would stay marked as a ghost.
    ping = VehiclePing("1", datetime.now(UTC), 25.8, -80.3, trip_id="T", current_stop_sequence=7)
    assert ping_json(ping)["current_stop_sequence"] == 7


def test_live_ghost_threshold_and_recovery(client, redis_url, monkeypatch):
    now = datetime.fromisoformat("2026-12-07T08:40:00-05:00")
    monkeypatch.setattr(trips, "utcnow", lambda: now)
    monkeypatch.setattr(live, "utcnow", lambda: now)
    monkeypatch.setitem(trips._delays_cache, "at", None)
    bus = dict(
        vehicle_id="V",
        trip_id="TA1",
        stop_id="A1",
        lat=25.8,
        lon=-80.3,
        gps_ts=now.isoformat(),
        current_stop_sequence=1,
    )
    with redis.Redis.from_url(redis_url) as cache:

        def check():
            trips._delays_cache["at"] = None
            cache.hset(LATEST_KEY, "V", json.dumps(bus))
            return client.get("/api/vehicles/delays").json()["issues"]

        assert check()["V"]["reason"] == "late"
        bus.update(stop_id="A2", lat=25.801)
        assert check()["V"]["reason"] == "unconfirmed"
        bus.update(current_stop_sequence=2)
        assert check() == {}


def test_api_predicts_alighting_on_affected_leg_only(client):
    from app.api.forecast import Forecast

    now = datetime.fromisoformat("2026-12-07T08:00:00-05:00")
    forecast = Forecast()
    forecast.model.learn(
        [dict(stop_id="A1", dest="A2", scheduled_at=now, actual=420, scheduled=300)] * 8
    )
    forecast.peers["A1", "A2"] = [
        dict(trip_id=f"other{i}", vehicle_id=str(i), actual=510, at_stop=now) for i in range(2)
    ]
    from app.api.road_events import Incident

    forecast.events = [Incident(25.8, -80.3, now, "crash", "US1", "", False)]
    client.app.state.forecast = forecast
    first = client.get("/api/plan", params={**START, **END}).json()["options"][0]
    assert first["legs"][1]["forecast"] == dict(
        segments=1, adjustment_s=210, traffic_s=150, incident="crash"
    )
    assert "forecast" not in first["legs"][3]
    assert "_segments" not in first["legs"][1]


@pytest.fixture
def router(client, monkeypatch):
    """A walking server where every walk is 600 m, plus 10 m to reach the path at each end."""
    seen = []

    def osrm(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        near = {"distance": 10}
        if "/table/" in request.url.path:
            rows = request.url.params["sources"].count(";") + 1
            columns = request.url.params["destinations"].count(";") + 1
            return httpx.Response(
                200,
                json={
                    "code": "Ok",
                    "distances": [[600] * columns for _ in range(rows)],
                    "sources": [near] * rows,
                    "destinations": [near] * columns,
                },
            )
        line = {"coordinates": [[-80.3, 25.8], [-80.3, 25.81]]}
        route = {"distance": 600, "geometry": line}
        return httpx.Response(200, json={"code": "Ok", "routes": [route], "waypoints": [near] * 2})

    client.app.state.settings.walk_router_url = "https://walk.test"
    monkeypatch.setattr(walking, "transport", httpx.MockTransport(osrm))
    monkeypatch.setattr(walking, "GAP_S", 0)
    monkeypatch.setitem(walking._turn, "next", 0.0)
    return seen


def test_walks_to_and_from_stops_follow_real_paths(client, router):
    first = client.get("/api/plan", params={**START, **END}).json()["options"][0]
    assert first["legs"][0]["duration_s"] == round(620 / walking.WALK_SPEED_MS)
    assert first["legs"][-1]["duration_s"] == round(620 / walking.WALK_SPEED_MS)
    assert first["walk_s"] > 1000
    # A real walk over the rider's limit rules the trip out.
    params = {**START, **END, "max_walk_s": 600}
    assert client.get("/api/plan", params=params).json()["options"] == []
    assert len(router) == 1  # the same places are only measured once
    assert router[0].headers["user-agent"].startswith("ghost-bus-miami")


def test_walking_path(client, router):
    ends = {"from_lat": 25.8, "from_lon": -80.3, "to_lat": 25.81, "to_lon": -80.3}
    body = client.get("/api/walk", params=ends).json()
    assert body == {"distance_m": 620, "path": [[25.8, -80.3], [25.81, -80.3]]}
    assert client.get("/api/walk", params={**ends, "to_lat": 26.5}).status_code == 422
    client.get("/api/walk", params=ends)
    assert len(router) == 1


def test_planning_survives_a_broken_walking_server(client, router, monkeypatch):
    for reply in (httpx.Response(500), httpx.Response(200, json={"code": "Ok"})):
        monkeypatch.setattr(walking, "transport", httpx.MockTransport(lambda _, r=reply: r))
        first = client.get("/api/plan", params={**START, **END}).json()["options"][0]
        assert first["legs"][0]["duration_s"] < 120
        ends = {"from_lat": 25.8, "from_lon": -80.3, "to_lat": 25.81, "to_lon": -80.3}
        assert client.get("/api/walk", params=ends).status_code == 503


def test_a_busy_walking_server_is_skipped(client, router, monkeypatch):
    monkeypatch.setitem(walking._turn, "next", walking.clock.monotonic() + 60)
    assert client.get("/api/plan", params={**START, **END}).json()["options"]
    assert router == []


def test_close_places_across_a_barrier_are_not_called_a_short_walk(client, router, monkeypatch):
    near = {**START, "to_lat": 25.8010, "to_lon": -80.2990}
    body = client.get("/api/plan", params=near).json()
    assert body["note"] == "walk" and body["walk_only_s"] == round(620 / walking.WALK_SPEED_MS)

    async def far(*_):
        return [[3000]]

    monkeypatch.setattr(walking, "distances", far)

    async def unmeasured(request, start, end, origin, dest, far, speed):
        return origin, dest

    monkeypatch.setattr(trip_search, "measure_walks", unmeasured)
    assert client.get("/api/plan", params=near).json()["note"] != "walk"


def test_a_longer_walk_reaches_farther_stops(client):
    # About 1.7 km north of B2, the last stop: beyond a short walk, within a long one.
    params = {**START, "to_lat": 25.8553, "to_lon": -80.2600, "max_walk_s": 3600}
    assert client.get("/api/plan", params=params).json()["note"] == "no_stops_near_end"

    far = client.get("/api/plan", params={**params, "far": True}).json()
    assert far["note"] is None
    [first, *_] = far["options"]
    assert first["legs"][-2]["alight"]["stop_id"] == "B2"
    assert 25 * 60 <= first["walk_s"] <= 35 * 60

    # The limit still applies, and an hour is the most anyone can ask for.
    short = client.get("/api/plan", params={**params, "far": True, "max_walk_s": 600}).json()
    assert short["options"] == [] and short["note"] == "no_stops_near_end"
    assert client.get("/api/plan", params={**params, "max_walk_s": 3601}).status_code == 422


def test_a_longer_walk_needs_a_real_path(client, router, monkeypatch):
    params = {**START, "to_lat": 25.8553, "to_lon": -80.2600, "max_walk_s": 3600, "far": True}
    assert client.get("/api/plan", params=params).json()["options"]

    # A stop across the water: near in a straight line, with no way to walk there.
    async def no_way(_, ends, stops):
        return [[600] * len(stops), [None] * len(stops)]

    monkeypatch.setattr(walking, "distances", no_way)
    assert client.get("/api/plan", params=params).json()["options"] == []

    async def not_answering(_, ends, stops):
        return [[None] * len(stops) for _ in ends]

    monkeypatch.setattr(walking, "distances", not_answering)
    assert client.get("/api/plan", params=params).status_code == 503


@pytest.fixture
def riding(client, monkeypatch):
    """Plan from a bus seen halfway between two stops at a given time."""

    def go(trip, a, b, hm, to, day="2026-12-07", **params):
        now = datetime.fromisoformat(f"{day}T{hm}:00-05:00")
        bus = {"vehicle_id": "9", "gps_ts": now.isoformat(), "trip_id": trip, "stop_id": b}
        bus |= {k: (STOPS[a][i] + STOPS[b][i]) / 2 for i, k in enumerate(("lat", "lon"))}

        async def vehicles(*args):
            return [bus]

        monkeypatch.setattr(aboard, "current_vehicles", vehicles)
        monkeypatch.setattr(trip_record, "current_vehicles", vehicles)
        monkeypatch.setattr(plan, "utcnow", lambda: now)
        monkeypatch.setattr(aboard, "utcnow", lambda: now)
        end = {"to_lat": STOPS[to][0], "to_lon": STOPS[to][1]}
        return client.get("/api/plan", params={"on_trip": trip, **end, **params}).json()

    return go


def rides(option):
    return [
        (leg["trip_id"], leg["alight"]["stop_id"]) for leg in option["legs"] if leg["type"] == "bus"
    ]


def test_on_a_bus_finds_where_to_get_off(riding):
    # Halfway from A1 (08:10) to A2 (08:15) at 08:14: about 90 seconds late.
    body = riding("TA1", "A1", "A2", "08:14", "B2")
    bus = body["bus"]
    assert [(s["stop_id"], s["at"][11:19]) for s in bus["stops"]] == [
        ("A2", "08:16:30"),
        ("XA", "08:21:30"),
    ]
    assert bus["route"]["short_name"] == "10" and bus["headsign"] == "To XA"
    [option] = body["options"]
    assert rides(option) == [("TA1", "XA"), ("TB2", "B2")]
    first = option["legs"][0]
    assert first["on_board"] and first["live"]["delay_s"] == 90
    assert first["path"][0] == [bus["lat"], bus["lon"]] and len(first["path"]) == first["stops"] + 1
    assert option["leave_at"] == "2026-12-07T08:14:00-05:00"


def test_on_a_late_bus_a_missed_connection_is_not_offered(riding):
    assert riding("TA1", "A1", "A2", "08:17", "B2")["options"]
    late = riding("TA1", "A1", "A2", "08:21", "B2")
    assert late["options"] == [] and late["note"] == "no_buses" and late["bus"]["stops"]


def test_on_a_bus_staying_on_or_getting_off_early(riding):
    [option] = riding("TC1", "A1", "C1", "08:28", "B2")["options"]
    assert rides(option) == [("TC1", "B2")] and option["transfers"] == 0
    # The rider's own choice of stop is kept, even when nothing leaves from there.
    chosen = riding("TC1", "A1", "C1", "08:28", "B2", get_off=2)
    assert chosen["options"] == [] and chosen["bus"]["get_off"] == 2
    # Once the bus has passed it, the best stop still ahead is used instead.
    passed = riding("TC1", "C1", "B2", "08:50", "B2", get_off=2)
    assert passed["bus"]["get_off"] is None and rides(passed["options"][0]) == [("TC1", "B2")]


def test_on_a_bus_going_the_wrong_way(riding):
    [option] = riding("TC1", "A1", "C1", "08:28", "A1")["options"]
    assert rides(option) == [("TC1", "C1"), ("TCback", "A1")]


def test_on_a_bus_with_several_more_rides(riding):
    [option] = riding("TZ0", "Z0", "Z1", "08:04", "Z4", max_walk_s=0)["options"]
    assert [trip for trip, _ in rides(option)] == ["TZ0", "TZ1", "TZ2", "TZ3"]
    # Already on it, so what kind of ride it is doesn't matter; the next ones do.
    assert riding("TZ1", "Z1", "Z2", "08:14", "Z2", max_walk_s=0, transit="bus")["options"]


def test_on_a_bus_that_is_gone(riding, client):
    gone = riding("TA1", "A1", "A2", "08:14", "B2", on_trip="other")
    assert gone["note"] == "bus_gone" and gone["options"] == []
    assert client.get("/api/plan", params=END).status_code == 422


@pytest.mark.parametrize(
    "a, b, hm, arrive",
    [
        ("N1", "N1", "02:55", "03:20"),  # waiting to leave
        ("N1", "N1", "03:04", "03:24"),  # leaving 4 minutes late
        ("N1", "N2", "03:09", "03:24"),  # on its way to the second stop
    ],
)
def test_on_a_night_bus_from_the_day_before(riding, a, b, hm, arrive):
    body = riding("TN", a, b, hm, "N3", day="2026-12-08")
    [option] = body["options"]
    late = option["legs"][0]["live"]["delay_s"]
    due = datetime.fromisoformat(option["legs"][0]["alight"]["at"]) + timedelta(seconds=late)
    assert due == datetime.fromisoformat(f"2026-12-08T{arrive}:00-05:00")
    assert body["bus"]["stops"][-1]["at"] == due.isoformat()


def test_a_late_night_bus_is_not_called_on_time():
    # Its first stop was due at 27:00 on Monday, and it is still there at 3:12 on Tuesday.
    bus = {"gps_ts": "2026-12-08T03:12:00-05:00", "lat": 25.6, "lon": -80.28}
    row = {"sequence": 1, "arr": 97200, "dep": 97200, "starting": True}
    row |= {"prev_sequence": None, "lat": 25.6, "lon": -80.28}
    days = [trips.service_day_origin(datetime(2026, 12, d).date()) for d in (8, 7)]
    assert trips.estimate_delay(bus, [row], days) == 12 * 60


def test_a_bus_leaving_after_4am_can_still_be_yesterdays(client, monkeypatch):
    now = datetime.fromisoformat("2026-12-08T04:20:00-05:00")
    monkeypatch.setattr(plan, "utcnow", lambda: now)
    ends = {
        f"{end}_{k}": STOPS[s][i]
        for end, s in (("from", "N1"), ("to", "N3"))
        for i, k in enumerate(("lat", "lon"))
    }
    [option] = client.get("/api/plan", params=ends).json()["options"]
    assert rides(option) == [("TD", "N3")]


def test_a_late_night_bus_that_stopped_is_flagged(client, schedule, redis_url, monkeypatch):
    # It left at 27:00 on Monday, and has been halfway to its second stop since 3:00.
    now = datetime.fromisoformat("2026-12-08T03:31:00-05:00")
    monkeypatch.setattr(trips, "utcnow", lambda: now)
    monkeypatch.setattr(live, "utcnow", lambda: now)
    monkeypatch.setitem(trips._delays_cache, "at", None)
    bus = {"vehicle_id": "V", "trip_id": "TN", "stop_id": "N2", "current_stop_sequence": 2}
    bus |= {"lat": 25.6, "lon": -80.27, "gps_ts": now.isoformat()}
    with psycopg.connect(schedule) as conn, redis.Redis.from_url(redis_url) as cache:
        cache.hset(LATEST_KEY, "V", json.dumps(bus))
        conn.execute(
            "CREATE TABLE IF NOT EXISTS vehicle_positions_20261208 PARTITION OF "
            "vehicle_positions FOR VALUES FROM ('2026-12-08 00:00+00') TO ('2026-12-09 00:00+00')"
        )
        conn.execute(
            "INSERT INTO vehicle_positions (vehicle_id, gps_ts, fetched_at, lat, lon, trip_id) "
            "SELECT 'V', t, t, %s, %s, 'TN' FROM generate_series(%s::timestamptz, %s, '1 min') t",
            (bus["lat"], bus["lon"], now - timedelta(minutes=31), now),
        )
        conn.commit()
        body = client.get("/api/vehicles/delays").json()
        conn.execute("DELETE FROM vehicle_positions")
    assert body["issues"] == {"V": {"trip_id": "TN", "reason": "stopped"}}


def test_the_newer_of_two_buses_on_a_trip_counts():
    now = datetime.fromisoformat("2026-12-07T08:30:00-05:00")

    def bus(vehicle_id, minutes, trip_id="T"):
        seen = (now - timedelta(minutes=minutes)).isoformat()
        return {"vehicle_id": vehicle_id, "trip_id": trip_id, "gps_ts": seen}

    new, old, parked = bus("1", 0), bus("9", 20), bus("5", 0, trip_id=None)
    assert live.newest_by_trip([new, old, parked]) == {"T": new}
    assert live.newest_by_trip([old, new]) == {"T": new}


def test_buses_say_where_they_are_headed(riding, client):
    riding("TA1", "A1", "A2", "08:14", "B2")
    [bus] = client.get("/api/buses", params={"trips": "TA1,TB1"}).json()
    assert bus["headsign"] == "To XA" and bus["last_stop"] == "Stop XA"
    assert bus["next_stop"] == "Stop A2" and bus["route_type"] == 3
    many = ",".join(map(str, range(61)))
    assert client.get("/api/buses", params={"trips": many}).status_code == 422


def test_progress_along_a_trip():
    def stop(n, stop_id, lat, secs):
        return dict(sequence=n, stop_id=stop_id, lat=lat, lon=-80.0, arr=secs, dep=secs)

    loop = [stop(1, "a", 25.0, 0), stop(2, "b", 25.1, 600), stop(3, "a", 25.0, 1200)]
    near_a = {"lat": 25.0, "lon": -80.0, "stop_id": "a"}
    assert aboard.progress(near_a, loop, -300) == (0, 0)  # waiting to start is not early
    assert aboard.progress(near_a, loop, 1230) == (1, 30)  # its second visit
    assert aboard.progress({**near_a, "current_stop_sequence": 3}, loop, 100) == (1, -1100)
    # No stop reported: read from where it is.
    assert aboard.progress({"lat": 25.05, "lon": -80.0}, loop[:2], 360) == (0, 60)
    assert aboard.progress(near_a, [], 0) is None


def test_on_a_bus_then_two_more_rides(riding):
    [option] = riding("TZ0", "Z0", "Z1", "08:04", "Z3", max_walk_s=0)["options"]
    assert [trip for trip, _ in rides(option)] == ["TZ0", "TZ1", "TZ2"]


def test_on_a_bus_a_longer_walk_to_the_next_one(riding, request, monkeypatch):
    # Too far apart for an ordinary change, so it takes looking farther around each stop.
    monkeypatch.setattr(trip_search, "TRANSFER_RADIUS_M", 50)
    [option] = riding("TA1", "A1", "A2", "08:13", "B2")["options"]
    assert rides(option) == [("TA1", "XA"), ("TB2", "B2")]
    # The real walk turns out to take over eight minutes: the 08:30 would be gone.
    request.getfixturevalue("router")
    assert riding("TA1", "A1", "A2", "08:13", "B2")["options"] == []


def test_rides_say_which_stops_of_the_trip_they_use(client):
    leg = client.get("/api/plan", params={**START, **END}).json()["options"][0]["legs"][1]
    assert (leg["board"]["sequence"], leg["alight"]["sequence"]) == (1, 3)


def test_ride_path_is_cut_from_the_route(client, monkeypatch):
    now = datetime.fromisoformat("2026-12-07T08:00:00-05:00")
    monkeypatch.setattr(trips, "utcnow", lambda: now)

    def path(trip, a, b):
        return client.get(f"/api/trips/{trip}/path", params={"from": a, "to": b})

    # The test routes share one diagonal shape, which passes near none of RA's later stops.
    assert path("TA1", 1, 3).status_code == 404
    assert path("other", 1, 2).status_code == 404
    assert client.get("/api/trips/TA1/path").status_code == 422


def test_part_of_a_path():
    corner = Path([(-80.0, 25.0), (-80.0, 25.01), (-79.99, 25.01)])
    first = corner.cumulative[1]
    part = corner.between(first / 2, first * 1.5)
    assert part[0] == pytest.approx((-80.0, 25.005)) and part[1] == (-80.0, 25.01)
    assert part[2][1] == 25.01 and -80.0 < part[2][0] < -79.99
    assert corner.between(0, corner.length) == corner.coords
