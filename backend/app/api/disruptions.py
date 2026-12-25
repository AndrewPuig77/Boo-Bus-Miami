"""Trip-specific live warnings shared by the map and route planner."""

import math
from datetime import datetime, timedelta

from redis.exceptions import RedisError

from app.api.live import newest_by_trip
from app.api.schedule import fetch_all


def metres_between(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(a))


STATIONARY_WINDOW = timedelta(minutes=30)
# Long enough to be a real warning: in saved history 46% of buses stopped 10 minutes
# mid-route moved within 5 more, against 28% of those stopped 15 minutes.
NOT_MOVING_WINDOW = timedelta(minutes=15)
MAX_PING_GAP = timedelta(seconds=120)
TERMINAL_M = 200

# When each bus trip starts, its scheduled waits, and where its first and last stops are.
BUS_TRIPS = """
SELECT t.trip_id,
   (SELECT coalesce(s.departure_secs,s.arrival_secs) FROM stop_times s
    WHERE s.feed_version_id=t.feed_version_id AND s.trip_id=t.trip_id
    ORDER BY s.stop_sequence LIMIT 1) AS start_secs,
   ARRAY(SELECT ARRAY[s.arrival_secs,s.departure_secs] FROM stop_times s
         WHERE s.feed_version_id=t.feed_version_id AND s.trip_id=t.trip_id
           AND s.departure_secs>s.arrival_secs) AS holds,
   ARRAY(SELECT ARRAY[ST_Y(p.geom::geometry),ST_X(p.geom::geometry)]
         FROM stop_times s JOIN stops p USING (feed_version_id, stop_id)
         WHERE s.feed_version_id=t.feed_version_id AND s.trip_id=t.trip_id
           AND s.stop_sequence IN (
               (SELECT min(x.stop_sequence) FROM stop_times x
                WHERE x.feed_version_id=t.feed_version_id AND x.trip_id=t.trip_id),
               (SELECT max(x.stop_sequence) FROM stop_times x
                WHERE x.feed_version_id=t.feed_version_id AND x.trip_id=t.trip_id))) AS ends
FROM trips t JOIN routes r USING (feed_version_id, route_id)
WHERE t.feed_version_id=%s AND t.trip_id=ANY(%s) AND r.route_type=3
"""

RECENT_PINGS = """
SELECT vehicle_id, trip_id,gps_ts,lat,lon FROM vehicle_positions
WHERE vehicle_id=ANY(%s) AND gps_ts BETWEEN %s AND %s ORDER BY gps_ts DESC
"""


def scheduled_holds(origin, holds):
    return [(origin + timedelta(seconds=a), origin + timedelta(seconds=b)) for a, b in holds]


def stationary_bus(vehicle, points, now, start, holds, window=STATIONARY_WINDOW):
    """Newest first. Require continuous observations after scheduled departure or a hold."""
    latest = datetime.fromisoformat(vehicle["gps_ts"])
    cutoff = latest - window
    if not timedelta(0) <= now - latest <= timedelta(seconds=90) or start > cutoff:
        return False
    if any(begin <= latest and end > cutoff for begin, end in holds):
        return False
    previous = latest
    for point in points:
        stamp = point["gps_ts"]
        if stamp > latest:
            continue
        if previous - stamp > MAX_PING_GAP or stamp < start:
            return False
        if metres_between(vehicle["lat"], vehicle["lon"], point["lat"], point["lon"]) > 30:
            return False
        if stamp <= cutoff:
            return True
        previous = stamp
    return False


def not_moving(vehicle, points, now, start, holds, ends):
    """Stopped mid-route for 15 minutes: maybe broken down, but too soon to call it a ghost.

    Waiting at the first or last stop is normal, so it doesn't count.
    """
    return all(
        metres_between(vehicle["lat"], vehicle["lon"], lat, lon) > TERMINAL_M for lat, lon in ends
    ) and stationary_bus(vehicle, points, now, start, holds, NOT_MOVING_WINDOW)


def likely_origin(origins, start_secs, now):
    """The service day a running trip most likely belongs to: the one it starts closest to now."""
    return min(origins, key=lambda o: abs(now - o - timedelta(seconds=start_secs or 0)))


async def bus_issues(state, vehicles, version, origins, now, delays):
    """Ghost buses as {vehicle_id: issue}, and {vehicle_id: trip_id} of buses not moving."""
    fresh = {
        trip_id: v
        for trip_id, v in newest_by_trip(vehicles).items()
        if "lat" in v
        and "lon" in v
        and timedelta(0) <= now - datetime.fromisoformat(v["gps_ts"]) <= timedelta(seconds=90)
    }
    if not fresh:
        return {}, {}
    schedules = await fetch_all(state.pool, BUS_TRIPS, (version, list(fresh)))
    if not schedules:
        return {}, {}
    rows = await fetch_all(
        state.pool,
        RECENT_PINGS,
        (
            [fresh[s["trip_id"]]["vehicle_id"] for s in schedules],
            now - STATIONARY_WINDOW - MAX_PING_GAP - timedelta(seconds=90),
            now,
        ),
    )
    traces = {}
    for row in rows:
        traces.setdefault((row["vehicle_id"], row["trip_id"]), []).append(row)
    issues, slow = {}, {}
    days = [likely_origin(origins, s["start_secs"], now) for s in schedules]
    keys = [
        f"ghost:{origin.date()}:{s['trip_id']}:{fresh[s['trip_id']]['vehicle_id']}"
        for s, origin in zip(schedules, days, strict=True)
    ]
    try:
        prior = await state.redis.mget(keys)
    except RedisError:
        prior = [None] * len(keys)
    updates = state.redis.pipeline(transaction=False)
    for s, origin, key, old in zip(schedules, days, keys, prior, strict=True):
        tid = s["trip_id"]
        v = fresh[tid]
        vid = v["vehicle_id"]
        seq = v.get("current_stop_sequence")
        delay = delays.get(vid)
        holds = scheduled_holds(origin, s["holds"])
        points = traces.get((vid, tid), [])
        start = origin + timedelta(seconds=s["start_secs"]) if s["start_secs"] is not None else now
        stopped = stationary_bus(v, points, now, start, holds)
        if stopped or (
            delay is not None and delay >= 1800 and not any(a <= now <= b for a, b in holds)
        ):
            reason = "stopped" if stopped else "late"
            updates.set(key, seq if seq is not None else -1, ex=3600)
        elif old is not None:
            # Motion alone (for example a tow) cannot confirm passenger service.
            if seq is not None and 0 <= int(old) < seq and delay is not None and delay < 1800:
                updates.delete(key)
                if not_moving(v, points, now, start, holds, s["ends"]):
                    slow[vid] = tid
                continue
            reason = "unconfirmed"
        else:
            if not_moving(v, points, now, start, holds, s["ends"]):
                slow[vid] = tid
            continue
        issues[vid] = {"trip_id": tid, "reason": reason}
    try:
        await updates.execute()
    except RedisError:
        pass
    return issues, slow
