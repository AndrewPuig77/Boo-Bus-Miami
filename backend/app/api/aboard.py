"""For riders already on a bus or train: which one it is, and where it is on its trip.

- /api/buses?trips=: where each of these running trips is headed and its next stop, so
  riders can recognize the one they're on. Which buses are nearby or on a route is worked
  out on the phone, so the rider's location isn't needed here.
- find_bus(): one trip's progress, used by /api/plan to plan from the bus itself.
"""

from datetime import datetime, timedelta

from fastapi import APIRouter, HTTPException, Query, Request
from redis.exceptions import RedisError

from app.api.disruptions import metres_between
from app.api.live import current_vehicles, utcnow
from app.api.reliability import current_service_day, route_names
from app.api.schedule import fetch_all
from app.service_days import TZ, VERSION_FOR_DAY, service_day_origin

router = APIRouter()

MAX_TRIPS = 60
# Beyond this, the trip was almost certainly matched to the wrong service day.
MAX_PLAUSIBLE_DELAY_S = 3 * 3600
# A night trip read as the next day's looks about 24 hours early, not parked at its first stop.
LONGEST_WAIT_S = 12 * 3600

TRIP = """
SELECT t.route_id, t.direction_id, t.headsign, r.route_type
FROM trips t JOIN routes r USING (feed_version_id, route_id)
WHERE t.feed_version_id = %s AND t.trip_id = %s
"""

STOPS = """
SELECT st.stop_sequence AS sequence, st.stop_id, s.name, s.wheelchair,
       ST_Y(s.geom::geometry) AS lat, ST_X(s.geom::geometry) AS lon,
       coalesce(st.arrival_secs, st.departure_secs) AS arr,
       coalesce(st.departure_secs, st.arrival_secs) AS dep
FROM stop_times st JOIN stops s USING (feed_version_id, stop_id)
WHERE st.feed_version_id = %s AND st.trip_id = %s
  AND coalesce(st.arrival_secs, st.departure_secs) IS NOT NULL
ORDER BY st.stop_sequence
"""

HEADED = """
SELECT t.trip_id, t.headsign, r.route_type,
       (SELECT s.name FROM stop_times st JOIN stops s USING (feed_version_id, stop_id)
        WHERE st.feed_version_id = t.feed_version_id AND st.trip_id = t.trip_id
        ORDER BY st.stop_sequence DESC LIMIT 1) AS last_stop,
       (SELECT s.name FROM stops s
        WHERE s.feed_version_id = t.feed_version_id AND s.stop_id = p.stop_id) AS next_stop
FROM unnest(%s::text[], %s::text[]) AS p(trip_id, stop_id)
JOIN trips t ON t.feed_version_id = %s AND t.trip_id = p.trip_id
JOIN routes r USING (feed_version_id, route_id)
"""


def lateness(bus: dict, a: dict | None, b: dict, secs: float, starting: bool) -> int:
    """Seconds late (negative: early) for a bus between stops `a` and `b`, `secs` into the day.

    The schedule is read partway between them, by how far along the bus is: comparing with
    the stop ahead alone would call every bus still on its way there early. `a` is None at
    the first stop.
    """
    due = b["dep"]
    if a:
        behind = metres_between(bus["lat"], bus["lon"], a["lat"], a["lon"])
        left = metres_between(bus["lat"], bus["lon"], b["lat"], b["lon"])
        share = behind / (behind + left) if behind + left else 0
        due = a["dep"] + share * (b["arr"] - a["dep"])
    late = round(secs - due)
    # Waiting to start is not early, unless it's by so much that this is the wrong day.
    return max(0, late) if starting and late > -LONGEST_WAIT_S else late


def progress(bus: dict, stops: list[dict], secs: float) -> tuple[int, int] | None:
    """The last stop the bus reached (as an index) and how many seconds late it is.

    `secs` is the time of the bus's position, in seconds into the service day.
    """

    def away(stop: dict) -> float:
        return metres_between(bus["lat"], bus["lon"], stop["lat"], stop["lon"])

    # The stop it is at or heading to. A loop can pass one twice; the number tells which.
    named = [i for i, s in enumerate(stops) if s["stop_id"] == bus.get("stop_id")]
    numbered = [i for i in named if stops[i]["sequence"] == bus.get("current_stop_sequence")]
    ahead = numbered or named
    if not ahead and len(stops) > 1:
        # Not reported: the pair of stops it is most nearly between.
        def detour(i: int) -> float:
            a, b = stops[i - 1], stops[i]
            between = metres_between(a["lat"], a["lon"], b["lat"], b["lon"])
            return away(a) + away(b) - between

        ahead = [min(range(1, len(stops)), key=detour)]
    found = []
    for i in ahead:
        last = max(0, i - 1)
        found.append((last, lateness(bus, stops[last] if i else None, stops[i], secs, last == 0)))
    return min(found, key=lambda f: abs(f[1]), default=None)


async def find_bus(request: Request, trip_id: str, now: datetime) -> dict | None:
    """The vehicle running this trip and the stops still ahead, or None if it can't be seen."""
    state = request.app.state
    try:
        vehicles = await current_vehicles(
            state.redis, timedelta(seconds=state.settings.vehicle_max_age_s)
        )
    except RedisError:
        return None
    running = [v for v in vehicles if v.get("trip_id") == trip_id]
    if not running:
        return None
    bus = max(running, key=lambda v: v["gps_ts"])
    seen = datetime.fromisoformat(bus["gps_ts"])

    best = None
    today = now.astimezone(TZ).date()
    # Just after midnight a trip can still belong to yesterday's service day.
    for day in (today, today - timedelta(days=1)):
        version = await fetch_all(state.pool, VERSION_FOR_DAY, {"day": day})
        if not version:
            continue
        stops = await fetch_all(state.pool, STOPS, (version[0]["id"], trip_id))
        origin = service_day_origin(day)
        spot = progress(bus, stops, (seen - origin).total_seconds())
        if spot and (best is None or abs(spot[1]) < abs(best["late"])):
            best = {"day": day, "v": version[0]["id"], "stops": stops}
            best |= {"origin": origin, "last": spot[0], "late": spot[1]}
    if best is None or abs(best["late"]) > MAX_PLAUSIBLE_DELAY_S:
        return None
    ahead = best["stops"][best["last"] + 1 :]
    [info] = await fetch_all(state.pool, TRIP, (best["v"], trip_id))
    if not ahead:
        return None
    return {
        **info,
        "trip_id": trip_id,
        "vehicle_id": bus["vehicle_id"],
        "lat": bus["lat"],
        "lon": bus["lon"],
        "gps_age_s": max(0, round((now - seen).total_seconds())),
        "day": best["day"],
        "origin": best["origin"],
        "late": best["late"],
        "last": best["stops"][best["last"]],
        "ahead": ahead,
    }


async def describe(pool, bus: dict, get_off: int | None, now: datetime) -> dict:
    """What the app shows about the rider's bus: where it is, and the stops it has left."""
    route_id = bus["route_id"]
    return {
        **{k: bus[k] for k in ("trip_id", "vehicle_id", "lat", "lon", "gps_age_s")},
        "route": (await route_names(pool, [route_id])).get(route_id, {"route_id": route_id}),
        "route_type": bus["route_type"],
        "headsign": bus["headsign"],
        "last_stop": bus["ahead"][-1]["name"],
        "get_off": get_off,
        "stops": [
            {
                **{k: s[k] for k in ("sequence", "stop_id", "name", "lat", "lon")},
                "at": max(
                    now, bus["origin"] + timedelta(seconds=s["arr"] + bus["late"])
                ).isoformat(),
            }
            for s in bus["ahead"]
        ],
    }


@router.get("/api/buses")
async def buses(request: Request, trips: str = Query(min_length=1, max_length=2000)) -> list[dict]:
    """Where these running trips are headed and their next stops."""
    wanted = set(trips.split(","))
    if len(wanted) > MAX_TRIPS:
        raise HTTPException(422, f"at most {MAX_TRIPS} trips")
    state = request.app.state
    try:
        vehicles = await current_vehicles(
            state.redis, timedelta(seconds=state.settings.vehicle_max_age_s)
        )
    except RedisError:
        vehicles = []
    running = {v["trip_id"]: v.get("stop_id") for v in vehicles if v.get("trip_id") in wanted}
    version = await fetch_all(state.pool, VERSION_FOR_DAY, {"day": current_service_day(utcnow())})
    if not running or not version:
        return []
    return await fetch_all(
        state.pool, HEADED, (list(running), list(running.values()), version[0]["id"])
    )
