"""Reliability endpoints over the detection test's tiny schedule (see test_detection_job)."""

import json
from datetime import UTC, date, datetime, timedelta

import psycopg
import pytest
import redis
from fastapi.testclient import TestClient
from psycopg import sql
from psycopg.rows import dict_row

from app.api import live, reliability, trips
from app.api.main import create_app
from app.config import Settings
from app.detection.job import Detector
from app.service_days import SERVICE_DOW, UNUSUAL_DAYS, service_day_origin, unusual_params
from app.worker.live_cache import LATEST_KEY
from tests.test_detection_job import DAY, STOP_LONS, loaded  # noqa: F401  (fixture)


@pytest.fixture(scope="module")
def judged(loaded):  # noqa: F811
    with psycopg.connect(loaded) as conn:
        Detector(conn).run_day(DAY, service_day_origin(DAY) + timedelta(hours=12))
    return loaded


@pytest.fixture
def client(judged, redis_url, monkeypatch):
    # A week after the judged day, just before the morning trips.
    now = datetime.fromisoformat("2026-12-07T07:55:00-05:00")
    monkeypatch.setattr(reliability, "utcnow", lambda: now)
    monkeypatch.setattr(reliability, "MIN_TRIPS_FOR_GRADE", 1)
    monkeypatch.setattr(reliability, "MIN_SAMPLES", 2)
    app = create_app(Settings(database_url=judged, redis_url=redis_url))
    with TestClient(app) as c:
        yield c


def test_today(client):
    body = client.get("/api/today").json()
    assert body["service_date"] == "2026-11-30"
    assert body["trips"] == {"completed": 2, "partial": 0, "canceled": 1, "ghost": 1, "no_data": 1}
    assert body["on_time_pct"] == 50.0  # T5's 4 stops on time, late T1's 4 not
    assert body["bunching_events"] == 1


def test_a_pair_that_bunches_again_counts_once(client, judged):
    """The same two buses, together again farther along."""
    columns = (
        "service_date, route_id, direction_id, lead_trip_id, trip_id, lead_vehicle_id, vehicle_id, "
        "stops, started_at, ended_at, min_gap_s, scheduled_gap_s"
    )
    with psycopg.connect(judged, autocommit=True) as conn:
        conn.execute(
            f"INSERT INTO bunching_events ({columns}, first_stop_sequence, last_stop_sequence) "
            f"SELECT {columns}, 90, 93 FROM bunching_events"
        )
        try:
            assert client.get("/api/today").json()["bunching_events"] == 1
            assert client.get("/api/routes/R1/report").json()["bunching_per_100_trips"] == 50.0
        finally:
            conn.execute("DELETE FROM bunching_events WHERE first_stop_sequence = 90")


def test_on_time_leaves_out_unjudged_trips(client, judged):
    with psycopg.connect(judged, autocommit=True) as conn:
        change = (
            "UPDATE trip_outcomes SET stops_observed = %s, stops_on_time = %s "
            "WHERE status = 'no_data'"
        )
        conn.execute(change, (4, 4))
        try:
            assert client.get("/api/today").json()["on_time_pct"] == 50.0
            report = client.get("/api/routes/R1/report").json()
            assert report["on_time_pct"] == 50.0
            assert report["daily"][0]["on_time_pct"] == 50.0
        finally:
            conn.execute(change, (0, 0))


def test_a_holiday_is_compared_with_the_schedule_it_runs(client, judged):
    """Christmas is a Friday this year, but buses run Sunday's schedule."""
    christmas = date(2026, 12, 25)
    unusual = [{"date": christmas, "isodow": 7}]
    assert reliability.day_type(christmas, unusual) == "sunday"
    assert reliability.day_type(date(2026, 12, 24), unusual) == "weekday"
    with psycopg.connect(judged, row_factory=dict_row) as conn:
        [v] = conn.execute("SELECT id FROM feed_versions WHERE is_active").fetchall()
        conn.execute(
            "INSERT INTO calendar (feed_version_id, service_id, monday, tuesday, wednesday, "
            "thursday, friday, saturday, sunday, start_date, end_date) "
            "VALUES (%s, 'SUN', false, false, false, false, false, false, true, "
            "'2026-11-01', '2026-12-31')",
            (v["id"],),
        )
        exception = (
            "INSERT INTO calendar_dates (feed_version_id, service_id, date, exception_type) "
            "VALUES (%s, %s, %s, %s)"
        )
        conn.execute(exception, (v["id"], "SUN", christmas, 1))
        # An extra service added to a normal day doesn't make it a Sunday.
        conn.execute(exception, (v["id"], "SUN", date(2026, 12, 24), 1))
        conn.execute(exception, (v["id"], "WK", christmas, 2))
        assert conn.execute(UNUSUAL_DAYS).fetchall() == unusual
        dow = sql.SQL("SELECT " + SERVICE_DOW.format(col="%(day)s::date") + " AS dow")
        for day, expected in ((christmas, 7), (date(2026, 12, 24), 4)):
            row = conn.execute(dow, {"day": day, **unusual_params(unusual)}).fetchone()
            assert row["dow"] == expected
        conn.rollback()


def test_report_cards(client):
    [card] = client.get("/api/report-cards").json()["routes"]
    assert card["short_name"] == "1"
    assert card["judged"] == 4  # no_data trips don't count
    assert card["showed_up_pct"] == 50.0
    assert card["ghost_pct"] == 25.0
    assert (card["grade"], card["score"]) == ("F", 50.0)


def test_route_report(client):
    body = client.get("/api/routes/R1/report").json()
    assert body["long_name"] == "ONE"
    assert body["bunching_per_100_trips"] == 50.0  # 1 event over 2 trips that ran
    assert body["daily"] == [
        {"date": "2026-11-30", "judged": 4, "missed_pct": 50.0, "on_time_pct": 50.0}
    ]
    assert [h["hour"] for h in body["by_hour"]] == [8, 9]
    assert client.get("/api/routes/nope/report").status_code == 404


def test_route_stops(client):
    stops = client.get("/api/routes/R1/stops").json()
    assert [s["stop_id"] for s in stops] == ["S1", "S2", "S3", "S4"]
    assert stops[0]["directions"] == [0]


def test_departures_with_arrival_ranges(client):
    body = client.get("/api/stops/S2/departures").json()
    assert body["day_type"] == "weekday"
    first = body["departures"][0]
    # The trolley route R2 also stops here; its T4 runs at 08:05 like T1.
    assert {d["trip_id"] for d in body["departures"][:2]} == {"T1", "T4"}

    t1 = next(d for d in body["departures"] if d["trip_id"] == "T1")
    assert t1["scheduled_at"] == "2026-12-07T08:05:00-05:00"
    # No worker has reported (empty Redis): fallback mode, live status unknown.
    assert body["mode"] == "down"
    assert t1["live"]["status"] == "unknown"
    history = t1["history"]
    # Last Monday's comparable buses at S2 were 17 minutes late and on time.
    assert history["samples"] == 2
    early = datetime.fromisoformat(history["early"])
    late = datetime.fromisoformat(history["late"])
    assert early < late
    assert late - early > timedelta(minutes=10)
    assert first["history"]["trips_judged"] >= 0

    only_r1 = client.get("/api/stops/S2/departures", params={"route_id": "R1"}).json()
    assert all(d["route"]["route_id"] == "R1" for d in only_r1["departures"])
    assert client.get("/api/stops/nope/departures").status_code == 404


def test_departures_with_live_data(client, redis_url):
    r = redis.Redis.from_url(redis_url, decode_responses=True)
    real_now = datetime.now(UTC)
    r.hset("feed:gtfs-rt-vehicle-positions:status", mapping={"last_ok": real_now.isoformat()})
    bus = {"vehicle_id": "300", "gps_ts": real_now.isoformat(), "trip_id": "T1", "lat": 0}
    r.hset(LATEST_KEY, "300", json.dumps(bus))
    r.close()

    body = client.get("/api/stops/S2/departures", params={"route_id": "R1"}).json()
    assert body["mode"] == "live"
    by_trip = {d["trip_id"]: d["live"] for d in body["departures"]}
    assert by_trip["T1"] == {"status": "tracking", "vehicle_id": "300", "gps_ts": bus["gps_ts"]}
    assert by_trip["T5"]["status"] == "not_tracking"


def test_a_late_bus_stays_listed_until_it_passes(client, redis_url, monkeypatch):
    # 08:35: T1 was due at stop 2 at 08:05.
    now = datetime.fromisoformat("2026-12-07T08:35:00-05:00")
    monkeypatch.setattr(reliability, "utcnow", lambda: now)
    monkeypatch.setattr(live, "utcnow", lambda: now)

    def listed(next_stop: int | None) -> list[str]:
        bus = {"vehicle_id": "300", "gps_ts": now.isoformat(), "trip_id": "T1", "lat": 0}
        with redis.Redis.from_url(redis_url) as r:
            r.hset("feed:gtfs-rt-vehicle-positions:status", mapping={"last_ok": now.isoformat()})
            r.hset(LATEST_KEY, "300", json.dumps(bus | {"current_stop_sequence": next_stop}))
        body = client.get("/api/stops/S2/departures", params={"route_id": "R1"}).json()
        return [d["trip_id"] for d in body["departures"]]

    assert listed(2)[0] == "T1"
    assert "T1" not in listed(3)
    assert "T1" not in listed(None)


def test_trip_while_running(client, monkeypatch):
    # 08:30 on the judged day: T1 left 17 minutes late and has passed stops 1-3.
    monkeypatch.setattr(
        trips, "utcnow", lambda: datetime.fromisoformat("2026-11-30T08:30:00-05:00")
    )
    body = client.get("/api/trips/T1").json()
    assert body["shape"] or len(body["stop_path"]) >= 2
    assert body["service_date"] == "2026-11-30"
    assert body["route"]["short_name"] == "1"
    assert body["route"]["grade"] == "F"
    assert body["shape"]["type"] == "LineString"
    assert body["progress"] == {"stops_total": 4, "stops_passed": 3}
    assert body["latest"]["stop_name"] == "Stop 3"
    assert body["latest"]["delay_s"] == pytest.approx(17 * 60, abs=30)
    assert body["next_stop"] == {
        "stop_id": "S4",
        "stop_name": "Stop 4",
        "scheduled_at": "2026-11-30T13:15:00+00:00",
    }
    # Its own record: the finished run of this same trip, 17 minutes late.
    assert body["history"]["judged"] == 1 and body["history"]["showed_up"] == 1
    assert body["history"]["typical_delay_s"] == pytest.approx(17 * 60, abs=30)


def test_trip_not_started_and_unknown(client, monkeypatch):
    monkeypatch.setattr(
        trips, "utcnow", lambda: datetime.fromisoformat("2026-11-30T08:30:00-05:00")
    )
    body = client.get("/api/trips/T2").json()  # scheduled 08:40, never showed up
    assert body["latest"] is None
    assert body["progress"]["stops_passed"] == 0
    assert body["next_stop"]["stop_id"] == "S1"
    assert body["history"]["judged"] == 1 and body["history"]["showed_up"] == 0
    assert client.get("/api/trips/nope").status_code == 404


def test_vehicle_delays(client, redis_url, monkeypatch):
    now = datetime.fromisoformat("2026-11-30T08:30:00-05:00")
    monkeypatch.setattr(trips, "utcnow", lambda: now)
    monkeypatch.setattr(live, "utcnow", lambda: now)
    monkeypatch.setitem(trips._delays_cache, "at", None)
    r = redis.Redis.from_url(redis_url, decode_responses=True)
    buses = {
        # At stop 3 (scheduled 08:10) at 08:27: 17 minutes late.
        "d1": {"trip_id": "T1", "stop_id": "S3", "gps_ts": "2026-11-30T08:27:00-05:00"},
        # Halfway from stop 2 (08:05) to stop 3 (08:10) at 08:07:30: on time, not early.
        "d4": {"trip_id": "T1", "stop_id": "S3", "gps_ts": "2026-11-30T08:07:30-05:00"},
        # Waiting at the first stop before its 08:40 departure: on time, not early.
        "d2": {"trip_id": "T2", "stop_id": "S1", "gps_ts": "2026-11-30T08:30:00-05:00"},
        # Not reporting a stop: no estimate.
        "d3": {"trip_id": "T5", "stop_id": None, "gps_ts": "2026-11-30T08:30:00-05:00"},
    }
    lons = {"d1": STOP_LONS[2], "d4": (STOP_LONS[1] + STOP_LONS[2]) / 2}
    for vid, b in buses.items():
        place = {"lat": 25.77, "lon": lons.get(vid, STOP_LONS[0])}
        r.hset(LATEST_KEY, vid, json.dumps({"vehicle_id": vid, **place, **b}))
    r.close()

    delays = client.get("/api/vehicles/delays").json()["delays"]
    assert delays["d1"] == 17 * 60
    assert delays["d2"] == 0
    assert delays["d4"] == pytest.approx(0, abs=2)
    assert "d3" not in delays


def test_nearby_stops(client):
    # About 100 m from Stop 2; the other stops are 2 km or more away.
    body = client.get("/api/stops/nearby", params={"lat": 25.77, "lon": -80.281}).json()
    assert [s["stop_id"] for s in body] == ["S2"]
    assert sorted(body[0]["route_ids"]) == ["R1", "R2"]
    assert 50 < body[0]["distance_m"] < 150
    assert client.get("/api/stops/nearby", params={"lat": 200, "lon": 0}).status_code == 422
