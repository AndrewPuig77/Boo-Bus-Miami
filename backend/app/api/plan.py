"""Trip planner: which buses get you from one place to another, with up to three transfers.

- /api/places?q=: addresses and places in Miami-Dade, looked up on OpenStreetMap's
  Nominatim. Its usage policy allows one lookup a second and no search-as-you-type, so
  lookups are spaced out, cached, and only made when someone submits a search.
- /api/plan: the best trips leaving in the next 90 minutes, each as its steps in order
  (walking and up to four rides), with how each bus is doing now
  and how its route has done lately.

Planning runs on the timetable. A trip that looks fast on a route whose buses often don't
show up is marked as such, which is the point of planning here instead of anywhere else.
"""

import asyncio
import json
import statistics
import time as clock
from datetime import datetime, timedelta
from functools import partial
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException, Query, Request
from psycopg import sql
from redis.exceptions import RedisError

from app.api import aboard, trips, walking
from app.api.connections import NEIGHBORS, longer_paths
from app.api.disruptions import metres_between
from app.api.live import current_mode, current_vehicles, utcnow
from app.api.reliability import ROUTE_TOTALS, card, current_service_day, route_names
from app.api.schedule import fetch_all
from app.service_days import (
    SERVICE_DOW,
    TZ,
    UNUSUAL_DAYS,
    VERSION_FOR_DAY,
    service_day_origin,
    services_cte,
    unusual_params,
)

router = APIRouter()

# Walking, at an easy pace. Distances to and from stops follow real paths when the walking
# server answers; otherwise they are straight lines stretched for street corners.
WALK_SPEED_MS = 1.2
WALK_SPEEDS_MS = {"slow": 0.8, "normal": WALK_SPEED_MS, "fast": 1.5}
WALK_DETOUR = 1.25
WALK_RADIUS_M = 800  # about a 12-minute walk to or from a stop
WALK_STOPS = 12  # nearest stops considered at each end
# When someone agrees to a longer walk: up to an hour in all, and more stops at each end.
MAX_WALK_S = 3600
FAR_STOPS = 24
TOO_CLOSE_M = 400  # closer than this, walking beats waiting for a bus
# The hour by which yesterday's last trips are over: some start after 4am and end near 6.
LATE_TRIPS_UNTIL = 6

TRANSFER_RADIUS_M = 250  # how far you'd walk between two buses
MIN_TRANSFER_S = 120  # time to get off one bus and be ready for the next
ROOMY_TRANSFER_S = 420  # the same, for riders who asked for more time
BOARD_WITHIN = timedelta(minutes=90)
ARRIVE_WITHIN = timedelta(hours=4)
FIRST_BUSES_PER_ROUTE = 2  # first-leg trips tried per route and direction
# Keep alternatives available for live ranking, even when a direct ride exists.
MAX_DIRECT = 10
MAX_TRANSFER = 12
NOT_TRACKING_WITHIN = timedelta(minutes=15)
HISTORY_DAYS = 30


def walk_seconds(metres: float, speed: float = WALK_SPEED_MS) -> int:
    return round(metres * WALK_DETOUR / speed)


def path_seconds(metres: float, speed: float = WALK_SPEED_MS) -> int:
    """Time to walk a distance measured along the path itself."""
    return round(metres / speed)


NEAR_STOPS = """
WITH here AS (SELECT ST_SetSRID(ST_MakePoint(%(lon)s, %(lat)s), 4326)::geography AS pt)
SELECT s.stop_id, ST_Distance(s.geom, here.pt) AS distance_m,
       ST_Y(s.geom::geometry) AS lat, ST_X(s.geom::geometry) AS lon
FROM stops s, here
WHERE s.feed_version_id = %(v)s AND ST_DWithin(s.geom, here.pt, %(radius)s)
  AND (NOT %(accessible)s OR s.wheelchair IS TRUE)
ORDER BY s.geom <-> here.pt
LIMIT %(limit)s
"""

# The closest stop for each route and direction, so a longer walk reaches buses that the
# nearest stops don't have.
FAR_ROUTE_STOPS = """
WITH here AS (SELECT ST_SetSRID(ST_MakePoint(%(lon)s, %(lat)s), 4326)::geography AS pt),
near AS (
    SELECT s.stop_id, ST_Distance(s.geom, here.pt) AS distance_m,
           ST_Y(s.geom::geometry) AS lat, ST_X(s.geom::geometry) AS lon
    FROM stops s, here
    WHERE s.feed_version_id = %(v)s AND ST_DWithin(s.geom, here.pt, %(radius)s)
      AND (NOT %(accessible)s OR s.wheelchair IS TRUE)
),
served AS (
    SELECT DISTINCT near.stop_id, near.distance_m, near.lat, near.lon, t.route_id, t.direction_id
    FROM near
    JOIN stop_times st ON st.feed_version_id = %(v)s AND st.stop_id = near.stop_id
    JOIN trips t ON t.feed_version_id = st.feed_version_id AND t.trip_id = st.trip_id
),
closest AS (
    SELECT DISTINCT ON (route_id, direction_id) stop_id, distance_m, lat, lon
    FROM served ORDER BY route_id, direction_id, distance_m, stop_id
)
SELECT DISTINCT stop_id, distance_m, lat, lon FROM closest ORDER BY distance_m LIMIT %(limit)s
"""

# Shared start: the stops near each end (with walking time) and every bus you could
# catch at a stop near the start. Times are seconds into the service day.
_ENDS = """
WITH {services},
o AS (SELECT * FROM unnest(%(o_stops)s::text[], %(o_walk)s::int[]) AS o(stop_id, walk_s)),
d AS (SELECT * FROM unnest(%(d_stops)s::text[], %(d_walk)s::int[]) AS d(stop_id, walk_s)),"""

_BOARD = """
board AS (
    SELECT st.trip_id, t.route_id, t.direction_id, st.stop_sequence, st.stop_id, o.walk_s,
           coalesce(st.departure_secs, st.arrival_secs) AS dep
    FROM o
    JOIN stop_times st ON st.feed_version_id = %(v)s AND st.stop_id = o.stop_id
    JOIN eligible t ON t.feed_version_id = st.feed_version_id AND t.trip_id = st.trip_id
    JOIN services ON services.service_id = t.service_id
    WHERE coalesce(st.departure_secs, st.arrival_secs) BETWEEN %(now)s + o.walk_s AND %(board_by)s
)"""

# Already on a bus: it's the only first ride, from the last stop it reached.
_ABOARD = """
board AS (
    SELECT st.trip_id, t.route_id, t.direction_id, st.stop_sequence, st.stop_id, 0 AS walk_s,
           coalesce(st.departure_secs, st.arrival_secs) AS dep
    FROM stop_times st JOIN trips t USING (feed_version_id, trip_id)
    WHERE st.feed_version_id = %(v)s AND st.trip_id = %(on_trip)s
      AND st.stop_sequence = %(on_sequence)s
)"""

# After getting off that bus: every bus at a stop they could be at by then.
_AFTER = """
board AS (
    SELECT st.trip_id, t.route_id, t.direction_id, st.stop_sequence, st.stop_id, o.walk_s,
           coalesce(st.departure_secs, st.arrival_secs) AS dep
    FROM unnest(%(o_stops)s::text[], %(o_walk)s::int[], %(o_ready)s::int[])
        AS o(stop_id, walk_s, ready)
    JOIN stop_times st ON st.feed_version_id = %(v)s AND st.stop_id = o.stop_id
    JOIN eligible t ON t.feed_version_id = st.feed_version_id AND t.trip_id = st.trip_id
    JOIN services ON services.service_id = t.service_id
    WHERE coalesce(st.departure_secs, st.arrival_secs) BETWEEN o.ready AND %(board_by)s
      AND (t.route_id, t.direction_id) IS DISTINCT FROM (%(on_route)s, %(on_direction)s::int)
)"""

# What changes in the searches below for a rider already on a bus: they may have chosen where
# to get off; a late bus reaches the next connection late; and if it's going the wrong way,
# the way back can be the same route.
_STARTING = {"get_off": "true", "late": "", "way_back": ""}
_RIDING = {
    "get_off": "(%(get_off)s::int IS NULL OR {stop}.stop_sequence = %(get_off)s)",
    "late": "+ %(late)s",
    "way_back": "OR l1.dir1 <> l2.dir2",
}

# One bus: for each trip, the stop pair that gets you there soonest, then with the least
# walking, then leaving as late as possible.
_DIRECT = """
SELECT DISTINCT ON (b.trip_id)
       b.trip_id AS trip1, b.route_id AS route1, b.direction_id AS dir1,
       b.stop_id AS board1, b.stop_sequence AS board1_seq, b.dep AS dep1, b.walk_s AS walk_to,
       a.stop_id AS alight1, a.stop_sequence AS alight1_seq,
       coalesce(a.arrival_secs, a.departure_secs) AS arr1, d.walk_s AS walk_from
FROM board b
JOIN stop_times a ON a.feed_version_id = %(v)s AND a.trip_id = b.trip_id
    AND a.stop_sequence > b.stop_sequence
JOIN d ON d.stop_id = a.stop_id
WHERE b.walk_s + d.walk_s <= %(max_walk)s AND {get_off}
ORDER BY b.trip_id, coalesce(a.arrival_secs, a.departure_secs) + d.walk_s, b.walk_s, b.dep DESC
"""

# Two buses. First legs: the next couple of buses per route and direction from the start,
# and every stop each reaches. Last legs: every bus reaching a stop near the end, and every
# stop it passes before that. They meet where a first leg's stop is within a short walk of
# a last leg's stop, with time to make the connection. Best option per pair of routes.
_TRANSFER = """,
first_trips AS (
    SELECT trip_id FROM (
        SELECT trip_id,
               rank() OVER (PARTITION BY route_id, direction_id ORDER BY min(dep)) AS n
        FROM board GROUP BY trip_id, route_id, direction_id
    ) ranked
    WHERE n <= %(per_route)s
),
leg1 AS (
    SELECT DISTINCT ON (b.trip_id, x.stop_id)
           b.trip_id AS trip1, b.route_id AS route1, b.direction_id AS dir1,
           b.stop_id AS board1, b.stop_sequence AS board1_seq, b.dep AS dep1,
           b.walk_s AS walk_to, x.stop_id AS alight1, x.stop_sequence AS alight1_seq,
           coalesce(x.arrival_secs, x.departure_secs) AS arr1
    FROM board b
    JOIN first_trips USING (trip_id)
    JOIN stop_times x ON x.feed_version_id = %(v)s AND x.trip_id = b.trip_id
        AND x.stop_sequence > b.stop_sequence
    WHERE {get_off}
    ORDER BY b.trip_id, x.stop_id, coalesce(x.arrival_secs, x.departure_secs), b.walk_s,
             b.dep DESC
),
last_trips AS (
    SELECT DISTINCT ON (st.trip_id)
           st.trip_id AS trip2, t.route_id AS route2, t.direction_id AS dir2,
           st.stop_id AS alight2, st.stop_sequence AS alight2_seq,
           coalesce(st.arrival_secs, st.departure_secs) AS arr2, d.walk_s AS walk_from
    FROM d
    JOIN stop_times st ON st.feed_version_id = %(v)s AND st.stop_id = d.stop_id
    JOIN eligible t ON t.feed_version_id = st.feed_version_id AND t.trip_id = st.trip_id
    JOIN services ON services.service_id = t.service_id
    WHERE coalesce(st.arrival_secs, st.departure_secs) BETWEEN %(now)s AND %(arrive_by)s
    ORDER BY st.trip_id, coalesce(st.arrival_secs, st.departure_secs) + d.walk_s
),
leg2 AS (
    SELECT l.*, y.stop_id AS board2, y.stop_sequence AS board2_seq,
           coalesce(y.departure_secs, y.arrival_secs) AS dep2
    FROM last_trips l
    JOIN stop_times y ON y.feed_version_id = %(v)s AND y.trip_id = l.trip2
        AND y.stop_sequence < l.alight2_seq
    WHERE coalesce(y.departure_secs, y.arrival_secs) >= %(now)s
),
xstops AS (SELECT DISTINCT alight1 FROM leg1),
near AS (
    SELECT xs.alight1, s2.stop_id AS board2, ST_Distance(s1.geom, s2.geom) AS xfer_m
    FROM xstops xs
    JOIN stops s1 ON s1.feed_version_id = %(v)s AND s1.stop_id = xs.alight1
    JOIN stops s2 ON s2.feed_version_id = %(v)s
        AND (NOT %(accessible)s OR (s1.wheelchair AND s2.wheelchair))
        AND ST_DWithin(s2.geom, s1.geom, %(xfer_radius)s)
),
options AS (
    SELECT DISTINCT ON (l1.route1, l1.dir1, l2.route2, l2.dir2)
           l1.*, n.xfer_m, l2.*
    FROM leg1 l1
    JOIN near n ON n.alight1 = l1.alight1
    JOIN leg2 l2 ON l2.board2 = n.board2
        AND l2.dep2 >= l1.arr1 {late} + %(min_xfer)s + round(n.xfer_m * %(walk_factor)s)
    WHERE (l1.route1 <> l2.route2 {way_back})
      AND l1.walk_to + l2.walk_from + round(n.xfer_m * %(walk_factor)s) <= %(max_walk)s
    ORDER BY l1.route1, l1.dir1, l2.route2, l2.dir2,
             l2.arr2 + l2.walk_from, l1.walk_to + l2.walk_from + n.xfer_m, l1.dep1 DESC,
             l2.dep2 - l1.arr1
)
SELECT * FROM options
ORDER BY arr2 + walk_from, walk_to + walk_from + xfer_m
LIMIT %(limit)s
"""


def _plain(parts: dict, stop: str = "") -> dict:
    return {k: sql.SQL(v.format(stop=stop)) for k, v in parts.items()}


STOPS_BY_ID = """
SELECT stop_id, name, code, wheelchair, round(ST_Y(geom::geometry)::numeric, 6)::float8 AS lat,
       round(ST_X(geom::geometry)::numeric, 6)::float8 AS lon
FROM stops WHERE feed_version_id = %s AND stop_id = ANY(%s)
"""

# Rail headsigns are service notes ("single track after 8 PM"), so the last stop is
# kept too, to say which way a train is going.
TRIPS_BY_ID = """
SELECT t.trip_id, t.route_id, t.direction_id, t.headsign, r.route_type, t.wheelchair,
       (SELECT coalesce(st.departure_secs, st.arrival_secs) FROM stop_times st
        WHERE st.feed_version_id=t.feed_version_id AND st.trip_id=t.trip_id
        ORDER BY st.stop_sequence LIMIT 1) AS start_secs,
       (SELECT s.name FROM stop_times st
        JOIN stops s ON s.feed_version_id = st.feed_version_id AND s.stop_id = st.stop_id
        WHERE st.feed_version_id = t.feed_version_id AND st.trip_id = t.trip_id
        ORDER BY st.stop_sequence DESC LIMIT 1) AS last_stop
FROM trips t
JOIN routes r ON r.feed_version_id = t.feed_version_id AND r.route_id = t.route_id
WHERE t.feed_version_id = %s AND t.trip_id = ANY(%s)
"""

# Next scheduled ride serving the same stop pair in order on this service day.
# Reuse the eligibility filter so a wheelchair search never advertises an unusable backup.
BACKUPS = """
WITH {services}
SELECT p.i, min(coalesce(b.departure_secs, b.arrival_secs)) - p.dep AS gap_s
FROM unnest(%(trips)s::text[], %(boards)s::text[], %(ends)s::text[], %(deps)s::int[])
    WITH ORDINALITY AS p(trip_id, board, alight, dep, i)
JOIN trips orig ON orig.feed_version_id = %(v)s AND orig.trip_id = p.trip_id
JOIN stop_times b ON b.feed_version_id = %(v)s AND b.stop_id = p.board
    AND coalesce(b.departure_secs, b.arrival_secs) > p.dep
JOIN eligible t ON t.feed_version_id = b.feed_version_id AND t.trip_id = b.trip_id
    AND t.route_id = orig.route_id AND t.direction_id IS NOT DISTINCT FROM orig.direction_id
    AND t.trip_id <> orig.trip_id
JOIN services ON services.service_id = t.service_id
JOIN stop_times a ON a.feed_version_id = t.feed_version_id AND a.trip_id = t.trip_id
    AND a.stop_id = p.alight AND a.stop_sequence > b.stop_sequence
GROUP BY p.i, p.dep
"""

# The stops each ride passes, in order, to draw the ride on the map.
RIDE_PATHS = """
SELECT r.i, st.stop_sequence, st.stop_id, coalesce(st.arrival_secs,st.departure_secs) AS secs,
       round(ST_Y(s.geom::geometry)::numeric, 6)::float8 AS lat,
       round(ST_X(s.geom::geometry)::numeric, 6)::float8 AS lon
FROM unnest(%(trips)s::text[], %(lo)s::int[], %(hi)s::int[])
    WITH ORDINALITY AS r(trip_id, lo, hi, i)
JOIN stop_times st ON st.feed_version_id = %(v)s AND st.trip_id = r.trip_id
    AND st.stop_sequence BETWEEN r.lo AND r.hi
JOIN stops s ON s.feed_version_id = st.feed_version_id AND s.stop_id = st.stop_id
ORDER BY r.i, st.stop_sequence
"""


async def near_stops(
    pool,
    version: int,
    lat: float,
    lon: float,
    accessible: bool,
    speed: float,
    far_walk_s: int = 0,
) -> list[dict]:
    """Stops within a short walk or, with far_walk_s, also those a longer walk reaches."""
    params = {
        "v": version,
        "lat": lat,
        "lon": lon,
        "radius": WALK_RADIUS_M,
        "limit": WALK_STOPS,
        "accessible": accessible,
    }
    rows = await fetch_all(pool, NEAR_STOPS, params)
    if far_walk_s:
        radius = max(WALK_RADIUS_M, far_walk_s * speed / WALK_DETOUR)
        far = {**params, "radius": radius, "limit": FAR_STOPS - len(rows)}
        known = {r["stop_id"] for r in rows}
        rows += [
            r for r in await fetch_all(pool, FAR_ROUTE_STOPS, far) if r["stop_id"] not in known
        ]
    for r in rows:
        r["walk_s"] = walk_seconds(r["distance_m"], speed)
    return rows


def ride_rows(rows: list[dict], legs: int) -> list[list[tuple]]:
    """Each option's rides as (trip, board stop, board seq, dep, alight stop, alight seq, arr)."""
    fields = ("trip", "board", "board_seq", "dep", "alight", "alight_seq", "arr")

    def ride(r: dict, n: int) -> tuple:
        return tuple(r[f"{f[:-4]}{n}_seq" if f.endswith("_seq") else f"{f}{n}"] for f in fields)

    return [[ride(r, n) for n in range(1, legs + 1)] for r in rows]


async def measure_walks(
    request, start: tuple, end: tuple, origin: list, dest: list, far: bool, speed: float
) -> tuple[list, list]:
    """Replace the estimated walks to and from stops with real ones, where known.

    Over a long walk a straight line can cross a bay, so there only real paths count.
    """
    stops = [*origin, *dest]
    found = await walking.distances(request, [start, end], [(s["lat"], s["lon"]) for s in stops])
    for i, s in enumerate(stops):
        metres = found[0 if i < len(origin) else 1][i]
        s["measured"] = metres is not None
        if metres is not None:
            s["walk_s"] = path_seconds(metres, speed)
    if not far or not request.app.state.settings.walk_router_url:
        return origin, dest
    if not any(s["measured"] for s in stops):
        raise HTTPException(503, "Longer walks can't be checked right now")
    return [s for s in origin if s["measured"]], [s for s in dest if s["measured"]]


async def after_getting_off(request, pool, services, params, bus, riding) -> list[tuple]:
    """One or two more rides after the rider's bus, from any stop it has left.

    The ordinary search, started from everywhere the bus lets them off, each at the time it
    gets there. They may walk as far to the next ride as from a starting place.
    Returns (rides, walks) pairs.
    """
    stops = {}
    for row in riding:
        stops.setdefault(row["alight"], row)
    # Every way to reach each stop on foot: when they'd be ready there, and the walk.
    ways: dict[str, list[tuple]] = {}
    for n in await fetch_all(
        pool, NEIGHBORS, {**params, "ids": list(stops), "xfer_radius": WALK_RADIUS_M}
    ):
        off, on_foot = stops[n["origin"]], walk_seconds(n["metres"], params["speed"])
        if on_foot <= params["max_walk"]:
            ready = off["arr"] + params["late"] + params["min_xfer"] + on_foot
            ways.setdefault(n["stop_id"], []).append((ready, on_foot, n["metres"], off))
    if not ways:
        return []
    soonest = {stop: min(w, key=lambda w: w[:2]) for stop, w in ways.items()}
    after = {
        **params,
        "o_stops": list(soonest),
        "o_ready": [w[0] for w in soonest.values()],
        "o_walk": [w[1] for w in soonest.values()],
        "board_by": params["arrive_by"],
    }
    prefix = sql.SQL(_ENDS + _AFTER).format(services=services)
    found = []
    for query, rides in ((_DIRECT, 1), (_TRANSFER, 2)):
        rows = await fetch_all(
            pool, prefix + sql.SQL(query).format(**_plain(_STARTING)), after, prepare=False
        )
        rows.sort(key=lambda r: r[f"arr{rides}"] + r["walk_from"])
        if rides == 1:  # the fastest per route, as from a starting place
            rows = list({(r["route1"], r["dir1"]): r for r in reversed(rows)}.values())[::-1]
        found += zip(rows, ride_rows(rows, rides), strict=True)

    trips_found = []
    for row, rides in found:
        # The shortest walk that still makes it, and the latest stop when they're equal.
        _, _, metres, off = min(
            (w for w in ways[row["board1"]] if w[0] <= row["dep1"]), key=lambda w: (w[1], -w[0])
        )
        first = tuple(
            off[k] for k in ("trip_id", "board", "seq", "dep", "alight", "last_seq", "arr")
        )
        changes = (metres, row["xfer_m"]) if len(rides) > 1 else (metres,)
        trips_found.append(([first, *rides], (0, row["walk_from"], changes)))
    trips_found.sort(key=lambda t: t[0][-1][6] + t[1][1])
    return await check_changes(request, pool, params, trips_found[:MAX_TRANSFER])


async def check_changes(request, pool, params: dict, options: list[tuple]) -> list[tuple]:
    """Measure the walk between a first and second ride, and drop trips it would miss."""
    if not options:
        return []
    offs = sorted({ride[0][4] for ride, _ in options})
    ons = sorted({ride[1][1] for ride, _ in options})
    at = {
        s["stop_id"]: (s["lat"], s["lon"])
        for s in await fetch_all(pool, STOPS_BY_ID, (params["v"], [*offs, *ons]))
    }
    found = await walking.distances(request, [at[s] for s in offs], [at[s] for s in ons])
    kept = []
    for ride, walk in options:
        _, last, changes = walk
        # Walks between rides are kept as straight lines, so undo the allowance for corners.
        if (metres := found[offs.index(ride[0][4])][ons.index(ride[1][1])]) is not None:
            changes = (metres / WALK_DETOUR, *changes[1:])
        ready = ride[0][6] + params["late"] + params["min_xfer"]
        ready += walk_seconds(changes[0], params["speed"])
        on_foot = last + sum(walk_seconds(m, params["speed"]) for m in changes)
        if ready <= ride[1][3] and on_foot <= params["max_walk"]:
            kept.append((ride, (0, last, changes)))
    return kept


def bus_stop_near(
    bus: dict,
    end: tuple,
    known: list,
    get_off: int | None,
    max_walk_s: int,
    accessible: bool,
    speed: float,
) -> list[dict]:
    """The rider's own bus's closest stop to the destination, or the one they chose.

    Busy areas have so many stops that it may not be among the nearest few.
    """
    stops = []
    for s in bus["ahead"]:
        on_foot = walk_seconds(metres_between(s["lat"], s["lon"], *end), speed)
        limit = max_walk_s if s["sequence"] == get_off else walk_seconds(WALK_RADIUS_M, speed)
        if (
            get_off in (None, s["sequence"])
            and on_foot <= limit
            and (s["wheelchair"] is True or not accessible)
        ):
            stops.append({**{k: s[k] for k in ("stop_id", "lat", "lon")}, "walk_s": on_foot})
    closest = min(stops, key=lambda s: s["walk_s"], default=None)
    if closest is None or any(k["stop_id"] == closest["stop_id"] for k in known):
        return []
    return [closest]


async def plan_day(
    request,
    pool,
    day,
    now: datetime,
    start: tuple,
    end: tuple,
    max_walk_s: int,
    mode: str,
    accessible: bool,
    far: bool,
    speed: float,
    min_transfer_s: int,
    bus: dict | None = None,
    get_off: int | None = None,
) -> dict:
    """Options on one service day's schedule, or a note on why there are none.

    With `bus`, the rider is already on it, and `start` is only where it is now.
    """
    version = await fetch_all(pool, VERSION_FOR_DAY, {"day": day})
    if not version:
        return {"options": [], "note": "no_schedule"}
    v = version[0]["id"]
    if bus:
        origin_stops = [{"stop_id": bus["last"]["stop_id"], "walk_s": 0}]
    else:
        origin_stops = await near_stops(pool, v, *start, accessible, speed)
    dest_stops = await near_stops(pool, v, *end, accessible, speed)
    far_walk_s = max_walk_s if far else 0
    if far:
        # Look farther only at an end with no stops; at both if stops weren't the problem.
        neither_empty = bool(origin_stops and dest_stops)
        if not bus and (neither_empty or not origin_stops):
            origin_stops = await near_stops(pool, v, *start, accessible, speed, far_walk_s)
        if neither_empty or not dest_stops:
            dest_stops = await near_stops(pool, v, *end, accessible, speed, far_walk_s)
    if not origin_stops:
        return {"options": [], "note": "no_stops_near_start"}
    if bus:
        dest_stops += bus_stop_near(bus, end, dest_stops, get_off, max_walk_s, accessible, speed)
    if not dest_stops:
        return {"options": [], "note": "no_stops_near_end"}
    measured, dest_stops = await measure_walks(
        request, start, end, [] if bus else origin_stops, dest_stops, far, speed
    )
    if not bus:
        origin_stops = measured

    origin = service_day_origin(day)
    now_s = int((now - origin).total_seconds())
    params = {
        "v": v,
        "day": day,
        "o_stops": [s["stop_id"] for s in origin_stops],
        "o_walk": [s["walk_s"] for s in origin_stops],
        "d_stops": [s["stop_id"] for s in dest_stops],
        "d_walk": [s["walk_s"] for s in dest_stops],
        "now": now_s,
        # A long walk to the stop shouldn't use up the time to look for a bus.
        "board_by": now_s + int(BOARD_WITHIN.total_seconds()) + far_walk_s,
        "arrive_by": now_s + int(ARRIVE_WITHIN.total_seconds()),
        "per_route": FIRST_BUSES_PER_ROUTE,
        "xfer_radius": TRANSFER_RADIUS_M,
        "min_xfer": min_transfer_s,
        "speed": speed,
        "walk_factor": WALK_DETOUR / speed,
        "limit": MAX_TRANSFER,
        "max_walk": max_walk_s,
        "accessible": accessible,
        "mode": mode,
        "on_trip": bus and bus["trip_id"],
        "on_sequence": bus and bus["last"]["sequence"],
        "on_route": bus and bus["route_id"],
        "on_direction": bus and bus["direction_id"],
        "get_off": get_off,
        # A late bus reaches the next connection late. An early one may wait, so don't count on it.
        "late": max(0, bus["late"]) if bus else 0,
    }
    # Filter before taking the first departure per route in every search round.
    services = services_cte(day) + sql.SQL("""
    , eligible AS NOT MATERIALIZED (
        SELECT t.* FROM trips t
        JOIN routes r USING (feed_version_id, route_id)
        WHERE t.feed_version_id = %(v)s AND (NOT %(accessible)s OR t.wheelchair IS TRUE)
          AND NOT EXISTS (
              SELECT 1 FROM trip_status ts
              WHERE ts.service_date = %(day)s AND ts.trip_id = t.trip_id
                AND ts.status = 'canceled'
          )
          AND (%(mode)s = 'all' OR (%(mode)s = 'bus' AND r.route_type = 3)
               OR (%(mode)s = 'metro' AND r.route_type IN (1, 2)))
    )
    """)
    prefix = sql.SQL(_ENDS + (_ABOARD if bus else _BOARD)).format(services=services)

    # Trips differ too much in their stops and connections to share one query plan.
    prepare = False if bus else None

    def ending(query: str, stop: str) -> sql.Composed:
        return sql.SQL(query).format(**_plain(_RIDING if bus else _STARTING, stop))

    direct = await fetch_all(pool, prefix + ending(_DIRECT, "a"), params, prepare)
    # Fastest bus per route and direction.
    best: dict[tuple, dict] = {}
    for r in sorted(direct, key=lambda r: (r["arr1"] + r["walk_from"], r["walk_to"])):
        best.setdefault((r["route1"], r["dir1"]), r)
    direct = list(best.values())[:MAX_DIRECT]
    riding = bus and [
        {
            "board": bus["last"]["stop_id"],
            "route_id": bus["route_id"],
            "trip_id": bus["trip_id"],
            "seq": bus["last"]["sequence"],
            "dep": bus["last"]["dep"],
            "alight": s["stop_id"],
            "last_seq": s["sequence"],
            "arr": s["arr"],
        }
        for s in bus["ahead"]
        if get_off in (None, s["sequence"])
    ]

    transfer = await fetch_all(pool, prefix + ending(_TRANSFER, "x"), params, prepare)

    rides = ride_rows(direct, 1) + ride_rows(transfer, 2)
    walks = [(r["walk_to"], r["walk_from"], ()) for r in direct] + [
        (r["walk_to"], r["walk_from"], (r["xfer_m"],)) for r in transfer
    ]
    if bus and len(rides) < 3:
        more = await after_getting_off(request, pool, services, params, bus, riding)
        soonest = min((r[-1][6] + w[1] for r, w in zip(rides, walks, strict=True)), default=None)
        for ride, walk in more:
            # Extra rides or walking are only worth it to arrive sooner.
            if soonest is None or ride[-1][6] + walk[1] < soonest:
                rides.append(ride)
                walks.append(walk)
    if len(rides) < (1 if bus else 3):
        on_foot = partial(walk_seconds, speed=speed)
        for _, path, last_walk in await longer_paths(pool, services, params, on_foot, riding):
            rides.append(list(path.rides))
            walks.append((path.initial, last_walk, path.changes))
    if not rides:
        return {"options": [], "note": "no_buses"}

    stop_ids = list({x for ride in rides for leg in ride for x in (leg[1], leg[4])})
    stops = {s["stop_id"]: s for s in await fetch_all(pool, STOPS_BY_ID, (v, stop_ids))}
    trip_ids = list({leg[0] for ride in rides for leg in ride})
    trip_info = {t["trip_id"]: t for t in await fetch_all(pool, TRIPS_BY_ID, (v, trip_ids))}
    flat = [leg for ride in rides for leg in ride]
    backups = await fetch_all(
        pool,
        sql.SQL(BACKUPS).format(services=services),
        {
            **params,
            "trips": [leg[0] for leg in flat],
            "boards": [leg[1] for leg in flat],
            "ends": [leg[4] for leg in flat],
            "deps": [leg[3] for leg in flat],
        },
    )
    gaps = {row["i"]: row["gap_s"] for row in backups}
    paths: dict[int, list] = {}
    segments: dict[int, list] = {}
    for p in await fetch_all(
        pool,
        RIDE_PATHS,
        {
            "v": v,
            "trips": [leg[0] for leg in flat],
            "lo": [leg[2] for leg in flat],
            "hi": [leg[5] for leg in flat],
        },
    ):
        stamp = origin + timedelta(seconds=p["secs"]) if p["secs"] is not None else None
        segments.setdefault(p["i"], []).append((p["stop_id"], stamp))
        paths.setdefault(p["i"], []).append([p["lat"], p["lon"]])

    def at(secs: int) -> datetime:
        return origin + timedelta(seconds=secs)

    def place(stop_id: str) -> dict:
        s = stops.get(stop_id, {"stop_id": stop_id, "name": None, "code": None})
        return dict(s)

    options = []
    n = 0
    for ride, (walk_to, walk_from, changes) in zip(rides, walks, strict=True):
        legs: list[dict] = []
        first, last = ride[0], ride[-1]
        if not bus:
            legs.append({"type": "walk", "to": place(first[1]), "duration_s": walk_to})
        for i, (trip_id, board, board_seq, dep, alight, alight_seq, arr) in enumerate(ride):
            n += 1
            if i:
                xfer_m = changes[i - 1]
                legs.append(
                    {
                        "type": "walk",
                        "to": place(board),
                        "distance_m": round(xfer_m),
                        "duration_s": walk_seconds(xfer_m, speed),
                        "transfer": True,
                    }
                )
            info = trip_info.get(trip_id, {})
            path = paths.get(n, [])
            legs.append(
                {
                    "type": "bus",
                    "trip_id": trip_id,
                    "route_id": info.get("route_id"),
                    "direction_id": info.get("direction_id"),
                    "headsign": info.get("headsign"),
                    "route_type": info.get("route_type"),
                    "wheelchair": info.get("wheelchair"),
                    "next_departure_gap_s": gaps.get(n),
                    "_day": day,
                    "_start": at(info["start_secs"])
                    if info.get("start_secs") is not None
                    else None,
                    "last_stop": info.get("last_stop"),
                    "board": {**place(board), "sequence": board_seq, "at": at(dep)},
                    "alight": {**place(alight), "sequence": alight_seq, "at": at(arr)},
                    "stops": max(len(path) - 1, 1),
                    "path": path,
                    "_segments": segments.get(n, []),
                }
            )
        if bus:
            # The ride is under way: draw it from where the bus is.
            legs[0]["on_board"] = True
            legs[0]["path"] = [[bus["lat"], bus["lon"]], *legs[0]["path"][1:]]
        legs.append({"type": "walk", "to": None, "duration_s": walk_from})
        options.append(
            {
                "transfers": len(ride) - 1,
                "leave_at": now if bus else at(first[3] - walk_to),
                "arrive_at": at(last[6] + walk_from),
                "walk_s": walk_to + walk_from + sum(walk_seconds(m, speed) for m in changes),
                "legs": legs,
            }
        )
    return {"options": options, "note": None}


# Comparable stop observations, batched across all candidates. Match the weekday's schedule
# and time within an hour, using Miami local time.
STOP_HISTORY = f"""
WITH points AS (
    SELECT * FROM unnest(%(routes)s::text[], %(dirs)s::int[], %(stops)s::text[],
                         %(times)s::timestamptz[]) WITH ORDINALITY
    AS p(route_id, direction_id, stop_id, target, i)
), observations AS (
    SELECT p.i, a.delay_s, a.scheduled_at,
           a.scheduled_at AT TIME ZONE 'America/New_York' AS local_at,
           p.target AT TIME ZONE 'America/New_York' AS local_target
    FROM points p JOIN stop_arrivals a ON a.stop_id = p.stop_id
        AND a.route_id = p.route_id AND a.direction_id IS NOT DISTINCT FROM p.direction_id
    WHERE a.service_date >= %(since)s AND a.observed_at < %(now)s
)
SELECT i, (array_agg(delay_s ORDER BY scheduled_at DESC))[1:100] AS delays
FROM observations
WHERE {SERVICE_DOW.format(col="local_at::date")} = {SERVICE_DOW.format(col="local_target::date")}
  AND abs(extract(epoch FROM (local_at::time - local_target::time))) <= 3600
GROUP BY i
"""


async def add_stop_history(pool, legs, now):
    points = {}
    for leg in legs:
        for key in ("board", "alight"):
            stop = leg[key]
            point = (leg["route_id"], leg["direction_id"], stop["stop_id"], stop["at"])
            points.setdefault(point, []).append(stop)
    routes, dirs, stops, times = zip(*points, strict=True)
    rows = await fetch_all(
        pool,
        STOP_HISTORY,
        {
            "routes": list(routes),
            "dirs": list(dirs),
            "stops": list(stops),
            "times": list(times),
            "since": current_service_day(now) - timedelta(days=90),
            **unusual_params(await fetch_all(pool, UNUSUAL_DAYS)),
            "now": now,
        },
    )
    groups = list(points.values())
    for row in rows:
        for stop in groups[row["i"] - 1]:
            stop["delays_s"] = sorted(row["delays"])


async def add_reliability(request: Request, options: list[dict], now: datetime) -> str:
    """Each bus leg's route record and live state. Returns the live-data mode."""
    pool = request.app.state.pool
    bus_legs = [leg for o in options for leg in o["legs"] if leg["type"] == "bus"]
    route_ids = list({leg["route_id"] for leg in bus_legs if leg["route_id"]})
    names = await route_names(pool, route_ids)
    await add_stop_history(pool, bus_legs, now)
    since = current_service_day(now) - timedelta(days=HISTORY_DAYS)
    totals = {
        r["route_id"]: card(r, 0)
        for r in await fetch_all(
            pool,
            ROUTE_TOTALS.format(route_filter="AND o.route_id = ANY(%(routes)s)"),
            {"since": since, "routes": route_ids},
        )
    }

    redis = request.app.state.redis
    mode = await current_mode(redis)
    by_trip: dict[str, dict] = {}
    delays: dict[str, int] = {}
    issues, slow = {}, {}
    if mode != "down":
        max_age = timedelta(seconds=request.app.state.settings.vehicle_max_age_s)
        try:
            vehicles = await current_vehicles(redis, max_age)
            by_trip = {v["trip_id"]: v for v in vehicles if v.get("trip_id")}
            snapshot = await trips.vehicle_delays(request)
            delays = snapshot["delays"]
            issues = snapshot.get("issues", {})
            slow = snapshot.get("not_moving", {})
        except RedisError:
            mode = "down"
    # How late each route and direction is running right now, from its buses on the road.
    running: dict[tuple, list[int]] = {}
    # Some routes (most city trolleys) never report positions; no bus on the road for them
    # is normal, not a warning sign.
    tracked = set(totals) | {v.get("route_id") for v in by_trip.values()}
    for v in by_trip.values():
        if v["vehicle_id"] in delays:
            key = (v.get("route_id"), v.get("direction_id"))
            running.setdefault(key, []).append(delays[v["vehicle_id"]])

    # A missing ping alone is not evidence of a no-show. Require a healthy feed,
    # another recent vehicle on the route and a trip already due to be underway.
    active_routes = {
        v.get("route_id")
        for v in by_trip.values()
        if timedelta(0) <= now - datetime.fromisoformat(v["gps_ts"]) <= timedelta(seconds=90)
    }
    suspects = []

    for leg in bus_legs:
        service_day, start = leg.pop("_day", None), leg.pop("_start", None)
        route_id = leg.pop("route_id")
        leg["route"] = names.get(route_id, {"route_id": route_id})
        c = totals.get(route_id)
        leg["record"] = (
            {
                k: c[k]
                for k in (
                    "grade",
                    "judged",
                    "showed_up_pct",
                    "on_time_pct",
                    "ghost_pct",
                    "typical_delay_s",
                )
            }
            if c and c["judged"]
            else None
        )
        vehicle = by_trip.get(leg["trip_id"])
        if vehicle:
            status = "tracking"
        elif mode == "down":
            status = "unknown"
        elif route_id not in tracked:
            status = "untracked"
        elif leg["board"]["at"] - now <= NOT_TRACKING_WITHIN:
            status = "not_tracking"  # due soon but no bus on the road for it
        else:
            status = "scheduled"
        age = None
        if vehicle:
            age = max(0, round((now - datetime.fromisoformat(vehicle["gps_ts"])).total_seconds()))
        route_now = running.get((route_id, leg["direction_id"]))
        leg["live"] = {
            "status": status,
            "gps_age_s": age,
            "vehicle_id": vehicle["vehicle_id"] if vehicle else None,
            "delay_s": delays.get(vehicle["vehicle_id"]) if vehicle else None,
            "route_running_late_s": round(statistics.median(route_now)) if route_now else None,
        }
        issue = issues.get(vehicle["vehicle_id"]) if vehicle else None
        if issue and issue["trip_id"] == leg["trip_id"]:
            leg["live"]["ghost_reason"] = issue["reason"]
        elif vehicle and slow.get(vehicle["vehicle_id"]) == leg["trip_id"]:
            leg["live"]["not_moving"] = True
        if (
            mode == "live"
            and status == "not_tracking"
            and leg["route_type"] == 3
            and route_id in active_routes
            and start is not None
            and now - start >= timedelta(minutes=5)
            and timedelta(0) <= leg["board"]["at"] - now <= timedelta(minutes=5)
        ):
            suspects.append((leg, service_day, start))

    if suspects:
        # A bus seen earlier may simply have lost its GPS connection.
        rows = await fetch_all(
            pool,
            """
            SELECT p.i FROM unnest(%s::text[], %s::date[], %s::timestamptz[])
                WITH ORDINALITY AS p(trip_id, day, started, i)
            WHERE NOT EXISTS (
                SELECT 1 FROM vehicle_positions v
                WHERE v.trip_id = p.trip_id AND (v.service_date = p.day OR v.service_date IS NULL)
                  AND v.gps_ts BETWEEN p.started - interval '15 minutes' AND %s
            )
            """,
            (
                [leg["trip_id"] for leg, _, _ in suspects],
                [d for _, d, _ in suspects],
                [s for _, _, s in suspects],
                now,
            ),
        )
        for row in rows:
            suspects[row["i"] - 1][0]["live"]["possible_no_show"] = True
    return mode


@router.get("/api/plan")
async def plan(
    request: Request,
    to_lat: float = Query(ge=-90, le=90),
    to_lon: float = Query(ge=-180, le=180),
    from_lat: float | None = Query(default=None, ge=-90, le=90),
    from_lon: float | None = Query(default=None, ge=-180, le=180),
    on_trip: str | None = Query(default=None, max_length=100),
    get_off: int | None = None,
    max_walk_s: int = Query(default=2100, ge=0, le=MAX_WALK_S),
    far: bool = False,
    transit: Literal["all", "bus", "metro"] = "all",
    accessible: bool = False,
    walk_speed: Literal["slow", "normal", "fast"] = "normal",
    roomy_transfers: bool = False,
) -> dict:
    """Bus trips from one point to another leaving soon, best first.

    With on_trip the rider is already on that bus or train, and get_off is the stop
    (its place in the trip) where they want to leave it; otherwise the best one is found.
    """
    now = utcnow()
    speed = WALK_SPEEDS_MS[walk_speed]
    bus = await aboard.find_bus(request, on_trip, now) if on_trip else None
    if bus:
        from_lat, from_lon = bus["lat"], bus["lon"]
        if get_off not in {s["sequence"] for s in bus["ahead"]}:
            get_off = None  # already passed
    elif on_trip:
        return {
            "server_time": now.isoformat(),
            "distance_m": 0,
            "walk_only_s": 0,
            "mode": None,
            "options": [],
            "note": "bus_gone",
        }
    elif from_lat is None or from_lon is None:
        raise HTTPException(422, "a starting point is needed")
    straight = metres_between(from_lat, from_lon, to_lat, to_lon)
    body: dict = {
        "server_time": now.isoformat(),
        "distance_m": round(straight),
        "walk_only_s": walk_seconds(straight, speed),
    }
    if not bus and not accessible and transit == "all" and straight < TOO_CLOSE_M:
        # A canal or highway in between can turn a short hop into a long way round.
        [[metres]] = await walking.distances(request, [(from_lat, from_lon)], [(to_lat, to_lon)])
        if metres is not None:
            body["walk_only_s"] = path_seconds(metres, speed)
        if body["walk_only_s"] <= min(max_walk_s, 2 * walk_seconds(TOO_CLOSE_M, speed)):
            return {**body, "options": [], "note": "walk"}

    pool = request.app.state.pool
    local_now = now.astimezone(TZ)
    # Early in the morning, yesterday's late-night trips are still running.
    days = [bus["day"] if bus else local_now.date()]
    if not bus and local_now.hour < LATE_TRIPS_UNTIL:
        days.insert(0, local_now.date() - timedelta(days=1))
    options: list[dict] = []
    note = None
    for day in days:
        found = await plan_day(
            request,
            pool,
            day,
            now,
            (from_lat, from_lon),
            (to_lat, to_lon),
            max_walk_s,
            transit,
            accessible,
            far,
            speed,
            ROOMY_TRANSFER_S if roomy_transfers else MIN_TRANSFER_S,
            bus,
            get_off,
        )
        options.extend(found["options"])
        note = note or found["note"]
    options.sort(key=lambda o: (o["arrive_at"], o["transfers"], o["walk_s"]))
    mode = await add_reliability(request, options, now) if options else None
    if bus:
        body["bus"] = await aboard.describe(request.app.state.pool, bus, get_off, now)
        # They're on it, so warnings about waiting for it don't apply.
        for o in options:
            o["legs"][0]["live"] = {
                "status": "tracking",
                "gps_age_s": bus["gps_age_s"],
                "vehicle_id": bus["vehicle_id"],
                "delay_s": bus["late"],
                "route_running_late_s": None,
            }
    for o in options:
        for k in ("leave_at", "arrive_at"):
            o[k] = o[k].isoformat()
        for leg in o["legs"]:
            if leg["type"] == "bus":
                request.app.state.forecast.apply(leg, now)
                leg["board"]["at"] = leg["board"]["at"].isoformat()
                leg["alight"]["at"] = leg["alight"]["at"].isoformat()
    return {**body, "mode": mode, "options": options, "note": None if options else note}


# Place search ---------------------------------------------------------------------------

# Miami-Dade County, as west,north,east,south.
MIAMI_DADE_VIEWBOX = "-80.88,25.98,-80.11,25.13"
PLACES_LIMIT = 40
PLACES_CACHE_S = 30 * 24 * 3600
LOOKUP_GAP_S = 1.1  # Nominatim: at most one request per second
_lookup = {"lock": asyncio.Lock(), "last": 0.0}
# Tests swap in a fake; None means the real network.
geocoder_transport: httpx.AsyncBaseTransport | None = None


def to_place(raw: dict) -> dict:
    parts = [p.strip() for p in raw.get("display_name", "").split(",") if p.strip()]
    name = raw.get("name") or (parts[0] if parts else "")
    rest = [p for p in parts if p != name]
    # The county, state, zip and country are the same for every result.
    for i, p in enumerate(rest):
        if "County" in p or p == "Florida":
            rest = rest[:i]
            break
    # "11401, NW 12th St" reads better as one line.
    if len(rest) > 1 and rest[0].isdigit():
        rest = [f"{rest[0]} {rest[1]}", *rest[2:]]
    return {
        "name": name,
        "address": ", ".join(rest[:3]),
        "lat": round(float(raw["lat"]), 6),
        "lon": round(float(raw["lon"]), 6),
    }


@router.get("/api/places")
async def places(request: Request, q: str = Query(min_length=3, max_length=120)) -> list[dict]:
    """Addresses and places in Miami-Dade matching q, best first."""
    settings = request.app.state.settings
    if not settings.geocoder_url:
        raise HTTPException(503, "Place search is turned off")
    query = " ".join(q.split())
    key = f"places:v2:{query.lower()}"
    redis = request.app.state.redis
    try:
        cached = await redis.get(key)
    except RedisError:
        cached = None
    if cached:
        return json.loads(cached)

    async with _lookup["lock"]:
        wait = _lookup["last"] + LOOKUP_GAP_S - clock.monotonic()
        if wait > 0:
            await asyncio.sleep(wait)
        try:
            async with httpx.AsyncClient(
                transport=geocoder_transport,
                timeout=8,
                headers={"User-Agent": settings.geocoder_user_agent},
            ) as client:
                resp = await client.get(
                    settings.geocoder_url,
                    params={
                        "q": query,
                        "format": "jsonv2",
                        "limit": PLACES_LIMIT,
                        "countrycodes": "us",
                        "viewbox": MIAMI_DADE_VIEWBOX,
                        "bounded": 1,
                        "accept-language": "en",
                    },
                )
                resp.raise_for_status()
                raw = resp.json()
        except (httpx.HTTPError, ValueError) as err:
            raise HTTPException(502, "Place search isn't working right now") from err
        finally:
            _lookup["last"] = clock.monotonic()

    results: list[dict] = []
    for r in raw:
        try:
            p = to_place(r)
        except (KeyError, ValueError):
            continue
        if not any(p["name"] == x["name"] and p["address"] == x["address"] for x in results):
            results.append(p)
    try:
        await redis.set(key, json.dumps(results), ex=PLACES_CACHE_S)
    except RedisError:
        pass
    return results
