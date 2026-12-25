"""One trip while it runs: how late the bus is, where it's headed, and how it usually does.

Used by the bus popup on the map. The live delay comes from the same linear referencing
the detection job uses (app.detection.analyze), run over the trip's pings so far, so the
popup and the report cards measure lateness the same way.
"""

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, HTTPException, Query, Request
from redis.exceptions import RedisError

from app.api.aboard import lateness
from app.api.disruptions import bus_issues
from app.api.live import current_vehicles, utcnow
from app.api.reliability import JUDGED, ROUTE_TOTALS, card, current_service_day, route_names
from app.api.schedule import fetch_all
from app.detection.analyze import Ping, StopTime, TripTrack, analyze_trip, has_started, locate_stops
from app.detection.geometry import Path
from app.detection.job import PING_LEAD, PING_TRAIL
from app.service_days import TZ, VERSION_FOR_DAY, service_day_origin

router = APIRouter()

HISTORY_DAYS = 30

# The service day the trip is running on: the one its newest ping was reported for. A
# trip just after midnight can still belong to yesterday's service day.
TRIP_DAY = """
SELECT service_date FROM vehicle_positions
WHERE trip_id = %s AND service_date BETWEEN %s AND %s
ORDER BY gps_ts DESC LIMIT 1
"""

TRIP = """
SELECT t.route_id, t.direction_id, t.headsign, ST_AsGeoJSON(sh.geom)::json AS shape
FROM trips t
LEFT JOIN shapes sh ON sh.feed_version_id = t.feed_version_id AND sh.shape_id = t.shape_id
WHERE t.feed_version_id = %s AND t.trip_id = %s
"""

TRIP_STOPS = """
SELECT st.stop_sequence, st.stop_id, s.name,
       ST_X(s.geom::geometry) AS lon, ST_Y(s.geom::geometry) AS lat,
       st.arrival_secs, st.departure_secs
FROM stop_times st
JOIN stops s USING (feed_version_id, stop_id)
WHERE st.feed_version_id = %s AND st.trip_id = %s
ORDER BY st.stop_sequence
"""

TRIP_PINGS = """
SELECT extract(epoch FROM gps_ts)::float8 AS ts, lon, lat
FROM vehicle_positions
WHERE service_date = %s AND trip_id = %s AND gps_ts BETWEEN %s AND %s
"""

# How the same scheduled trip did on earlier days (trip IDs are stable within a schedule).
TRIP_HISTORY = f"""
SELECT count(*) FILTER (WHERE {JUDGED}) AS judged,
       count(*) FILTER (WHERE status IN ('completed', 'partial')) AS showed_up,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY median_delay_s)
           FILTER (WHERE status IN ('completed', 'partial')) AS typical_delay_s
FROM trip_outcomes
WHERE trip_id = %s AND service_date > %s
"""


# Live lateness for every bus, for coloring the map. Each bus reports the stop it is at or
# heading to; how far it is between the stop before and that one says when it was due there.
# Cheap enough for every bus at once, unlike the full linear referencing used per trip above.
STOP_SCHEDULE = """
SELECT v.vehicle_id, st.stop_sequence AS sequence,
       coalesce(st.arrival_secs, st.departure_secs) AS arr,
       coalesce(st.departure_secs, st.arrival_secs) AS dep,
       ST_Y(s.geom::geometry) AS lat, ST_X(s.geom::geometry) AS lon,
       p.stop_sequence AS prev_sequence, p.dep AS prev_dep, p.lat AS prev_lat, p.lon AS prev_lon,
       NOT EXISTS (
           SELECT 1 FROM stop_times x
           WHERE x.feed_version_id = st.feed_version_id AND x.trip_id = st.trip_id
             AND x.stop_sequence < p.stop_sequence
             AND coalesce(x.departure_secs, x.arrival_secs) IS NOT NULL
       ) AS starting
FROM unnest(%(vehicles)s::text[], %(trips)s::text[], %(stops)s::text[])
    AS v(vehicle_id, trip_id, stop_id)
JOIN stop_times st ON st.feed_version_id = %(v)s
    AND st.trip_id = v.trip_id AND st.stop_id = v.stop_id
    AND coalesce(st.arrival_secs, st.departure_secs) IS NOT NULL
JOIN stops s ON s.feed_version_id = st.feed_version_id AND s.stop_id = st.stop_id
LEFT JOIN LATERAL (
    SELECT b.stop_sequence, coalesce(b.departure_secs, b.arrival_secs) AS dep,
           ST_Y(g.geom::geometry) AS lat, ST_X(g.geom::geometry) AS lon
    FROM stop_times b JOIN stops g USING (feed_version_id, stop_id)
    WHERE b.feed_version_id = st.feed_version_id AND b.trip_id = st.trip_id
      AND b.stop_sequence < st.stop_sequence
      AND coalesce(b.departure_secs, b.arrival_secs) IS NOT NULL
    ORDER BY b.stop_sequence DESC LIMIT 1
) p ON true
"""

# Beyond this, the match is almost certainly the wrong service day or a bad report.
MAX_PLAUSIBLE_DELAY_S = 3 * 3600
DELAYS_CACHE_S = 15  # the positions feed is polled every 15 seconds

_delays_cache: dict = {"at": None, "body": None}


def estimate_delay(bus: dict, rows: list[dict], origins: list[datetime]) -> int | None:
    """Seconds late (negative: early) where the bus is now, or None if unknown.

    A stop can appear twice on a loop: the bus's own stop number says which visit it is. A
    trip can also belong to yesterday's service day, so the most plausible pairing (the
    smallest delay) wins.
    """
    gps_ts = datetime.fromisoformat(bus["gps_ts"])
    numbered = [r for r in rows if r["sequence"] == bus.get("current_stop_sequence")]
    best: int | None = None
    for r in numbered or rows:
        before = None
        if r["prev_sequence"] is not None:
            before = {"dep": r["prev_dep"], "lat": r["prev_lat"], "lon": r["prev_lon"]}
        for origin in origins:
            secs = (gps_ts - origin).total_seconds()
            delay = lateness(bus, before, r, secs, r["starting"])
            if abs(delay) <= MAX_PLAUSIBLE_DELAY_S and (best is None or abs(delay) < abs(best)):
                best = delay
    return best


@router.get("/api/vehicles/delays")
async def vehicle_delays(request: Request) -> dict:
    """Roughly how late each in-service bus is right now: {vehicle_id: seconds}."""
    now = utcnow()
    cached = _delays_cache["at"]
    if cached and (now - cached).total_seconds() < DELAYS_CACHE_S:
        return _delays_cache["body"]

    state = request.app.state
    try:
        vehicles = await current_vehicles(
            state.redis, timedelta(seconds=state.settings.vehicle_max_age_s)
        )
    except RedisError:
        vehicles = []
    fleet = [v for v in vehicles if v.get("trip_id")]
    vehicles = [v for v in fleet if v.get("stop_id")]

    today = current_service_day(now)
    version = await fetch_all(state.pool, VERSION_FOR_DAY, {"day": today})
    rows: dict[str, list[dict]] = {}
    if vehicles and version:
        for r in await fetch_all(
            state.pool,
            STOP_SCHEDULE,
            {
                "v": version[0]["id"],
                "vehicles": [v["vehicle_id"] for v in vehicles],
                "trips": [v["trip_id"] for v in vehicles],
                "stops": [v["stop_id"] for v in vehicles],
            },
        ):
            rows.setdefault(r["vehicle_id"], []).append(r)

    # A trip can belong to yesterday's service day until it ends, hours after midnight.
    local_today = now.astimezone(TZ).date()
    origins = [service_day_origin(local_today - timedelta(days=n)) for n in (0, 1)]
    delays = {}
    for v in vehicles:
        delay = estimate_delay(v, rows.get(v["vehicle_id"], []), origins)
        if delay is not None:
            delays[v["vehicle_id"]] = delay

    issues, slow = (
        await bus_issues(state, fleet, version[0]["id"], origins, now, delays)
        if version
        else ({}, {})
    )
    body = {
        "server_time": now.isoformat(),
        "delays": delays,
        "issues": issues,
        "not_moving": slow,
    }
    _delays_cache.update(at=now, body=body)
    return body


def at(ts: float) -> str:
    return datetime.fromtimestamp(ts, UTC).isoformat()


@router.get("/api/trips/{trip_id}")
async def trip(request: Request, trip_id: str) -> dict:
    """A running trip's progress against the schedule, its path, and its track record."""
    pool = request.app.state.pool
    now = utcnow()
    today = current_service_day(now)
    found = await fetch_all(pool, TRIP_DAY, (trip_id, today - timedelta(days=1), today))
    day = found[0]["service_date"] if found else today

    version = await fetch_all(pool, VERSION_FOR_DAY, {"day": day})
    info = await fetch_all(pool, TRIP, (version[0]["id"], trip_id)) if version else []
    if not info:
        raise HTTPException(404, "unknown trip")
    info = info[0]
    rows = await fetch_all(pool, TRIP_STOPS, (version[0]["id"], trip_id))

    # Scheduled times as unix seconds; the first stop is judged on departure, the rest on
    # arrival, exactly as in detection.
    origin = service_day_origin(day).timestamp()
    stops: list[StopTime] = []
    names: dict[int, str] = {}
    for r in rows:
        arr, dep = r["arrival_secs"], r["departure_secs"]
        secs = dep if not stops and dep is not None else arr if arr is not None else dep
        if secs is None:
            continue
        stops.append(StopTime(r["stop_sequence"], r["stop_id"], r["lon"], r["lat"], origin + secs))
        names[r["stop_sequence"]] = r["name"]

    shape = info["shape"]
    coords = shape["coordinates"] if shape else []
    path = Path([tuple(c) for c in coords]) if len(coords) >= 2 else None

    track = TripTrack.for_stops(stops)
    if stops and path:
        lo = datetime.fromtimestamp(stops[0].scheduled, UTC) - PING_LEAD
        hi = min(now, datetime.fromtimestamp(stops[-1].scheduled, UTC) + PING_TRAIL)
        pings = [
            Ping(p["ts"], p["lon"], p["lat"])
            for p in await fetch_all(pool, TRIP_PINGS, (day, trip_id, lo, hi))
        ]
        track = analyze_trip(path, stops, pings)
        if not has_started(track):  # still finishing the trip before, or waiting to leave
            track = TripTrack.for_stops(stops)

    last = track.arrivals[-1] if track.arrivals else None
    passed = sum(s.sequence <= last.sequence for s in stops) if last else 0
    upcoming = stops[passed] if passed < len(stops) else None

    history = (await fetch_all(pool, TRIP_HISTORY, (trip_id, day - timedelta(days=HISTORY_DAYS))))[
        0
    ]
    typical = history["typical_delay_s"]

    route_id = info["route_id"]
    totals = await fetch_all(
        pool,
        ROUTE_TOTALS.format(route_filter="AND o.route_id = %(route)s"),
        {"since": today - timedelta(days=HISTORY_DAYS), "route": route_id},
    )
    report = card(totals[0], 0) if totals and totals[0]["judged"] else None
    route = (await route_names(pool, [route_id])).get(route_id, {"route_id": route_id})

    return {
        "trip_id": trip_id,
        "service_date": day.isoformat(),
        "headsign": info["headsign"],
        "direction_id": info["direction_id"],
        "route": {
            **route,
            "grade": report["grade"] if report else None,
            "on_time_pct": report["on_time_pct"] if report else None,
            "showed_up_pct": report["showed_up_pct"] if report else None,
        },
        "shape": shape,
        "stop_path": [[r["lat"], r["lon"]] for r in rows] if len(coords) < 2 else None,
        "progress": {"stops_total": len(stops), "stops_passed": passed},
        "latest": (
            {
                "stop_id": last.stop_id,
                "stop_name": names.get(last.sequence),
                "delay_s": last.delay_s,
                "at": at(last.observed),
            }
            if last
            else None
        ),
        "next_stop": (
            {
                "stop_id": upcoming.stop_id,
                "stop_name": names.get(upcoming.sequence),
                "scheduled_at": at(upcoming.scheduled),
            }
            if upcoming
            else None
        ),
        "history": {
            "days": HISTORY_DAYS,
            "judged": history["judged"],
            "showed_up": history["showed_up"],
            "typical_delay_s": round(typical) if typical is not None else None,
        },
    }


@router.get("/api/trips/{trip_id}/path")
async def ride_path(
    request: Request,
    trip_id: str,
    start: int = Query(alias="from"),
    end: int = Query(alias="to"),
) -> list[tuple[float, float]]:
    """The streets or tracks a ride follows between two stops of a trip, as [lat, lon].

    `from` and `to` are the stops' places in the trip, since a loop can pass a stop twice.
    """
    pool = request.app.state.pool
    version = await fetch_all(pool, VERSION_FOR_DAY, {"day": current_service_day(utcnow())})
    info = await fetch_all(pool, TRIP, (version[0]["id"], trip_id)) if version else []
    shape = info[0]["shape"] if info else None
    if not shape or len(shape["coordinates"]) < 2:
        raise HTTPException(404, "no path for this trip")
    rows = await fetch_all(pool, TRIP_STOPS, (version[0]["id"], trip_id))
    stops = [StopTime(r["stop_sequence"], r["stop_id"], r["lon"], r["lat"], 0) for r in rows]
    path = Path([tuple(c) for c in shape["coordinates"]])
    along = {s.sequence: a for s, a in zip(stops, locate_stops(path, stops), strict=True)}
    a, b = along.get(start), along.get(end)
    if a is None or b is None or b <= a:
        raise HTTPException(404, "no path between these stops")
    return [(round(lat, 6), round(lon, 6)) for lon, lat in path.between(a, b)]
