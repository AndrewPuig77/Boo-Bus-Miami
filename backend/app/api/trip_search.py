"""The timetable half of trip planning: which rides connect two places on one service day.

Direct rides and one transfer come from SQL here; longer trips from app.api.connections.
How the buses are really doing is added afterwards (app.api.trip_record).
"""

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from functools import partial

from fastapi import HTTPException
from psycopg import sql

from app.api import walking
from app.api.connections import NEIGHBORS, Ride, Walks, longer_paths, ride_from
from app.api.schedule import fetch_all, version_for_day
from app.api.walking import WALK_DETOUR, path_seconds, walk_seconds
from app.detection.geometry import metres_between
from app.service_days import service_day_origin, services_cte

WALK_RADIUS_M = 800  # about a 12-minute walk to or from a stop
WALK_STOPS = 12  # nearest stops considered at each end
# When someone agrees to a longer walk: up to an hour in all, and more stops at each end.
MAX_WALK_S = 3600
FAR_STOPS = 24

TRANSFER_RADIUS_M = 250  # how far you'd walk between two buses
BOARD_WITHIN = timedelta(minutes=90)
ARRIVE_WITHIN = timedelta(hours=4)
FIRST_BUSES_PER_ROUTE = 2  # first-leg trips tried per route and direction
# Keep alternatives available for live ranking, even when a direct ride exists.
MAX_DIRECT = 10
MAX_TRANSFER = 12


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

# Trips a rider can use. Filtered before taking the first departure per route in every
# search round.
_ELIGIBLE = """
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
SELECT r.i, st.stop_id, coalesce(st.arrival_secs,st.departure_secs) AS secs,
       round(ST_Y(s.geom::geometry)::numeric, 6)::float8 AS lat,
       round(ST_X(s.geom::geometry)::numeric, 6)::float8 AS lon
FROM unnest(%(trips)s::text[], %(lo)s::int[], %(hi)s::int[])
    WITH ORDINALITY AS r(trip_id, lo, hi, i)
JOIN stop_times st ON st.feed_version_id = %(v)s AND st.trip_id = r.trip_id
    AND st.stop_sequence BETWEEN r.lo AND r.hi
JOIN stops s ON s.feed_version_id = st.feed_version_id AND s.stop_id = st.stop_id
ORDER BY r.i, st.stop_sequence
"""


@dataclass(frozen=True)
class Wishes:
    """What the rider asked for, besides where to go."""

    max_walk_s: int
    mode: str  # all, bus or metro
    accessible: bool
    far: bool  # look for stops beyond a short walk
    speed: float  # on foot, in metres a second
    min_transfer_s: int
    get_off: int | None = None  # the stop to leave the bus they're on, by its place in the trip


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


def ride_rows(rows: list[dict], count: int) -> list[list[Ride]]:
    """Each option's rides, from columns numbered like board1 and board1_seq."""

    def ride(r: dict, n: int) -> Ride:
        return Ride(
            trip_id=r[f"trip{n}"],
            board=r[f"board{n}"],
            board_seq=r[f"board{n}_seq"],
            dep=r[f"dep{n}"],
            alight=r[f"alight{n}"],
            alight_seq=r[f"alight{n}_seq"],
            arr=r[f"arr{n}"],
        )

    return [[ride(r, n) for n in range(1, count + 1)] for r in rows]


def arrival(trip: tuple[list[Ride], Walks]) -> int:
    """When a trip reaches the destination, the last walk included."""
    rides, walks = trip
    return rides[-1].arr + walks.from_last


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


async def after_getting_off(request, pool, services, params, riding) -> list[tuple]:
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
        changes = (metres, row["xfer_m"]) if len(rides) > 1 else (metres,)
        trips_found.append(([ride_from(off), *rides], Walks(0, row["walk_from"], changes)))
    trips_found.sort(key=arrival)
    return await check_changes(request, pool, params, trips_found[:MAX_TRANSFER])


async def check_changes(request, pool, params: dict, options: list[tuple]) -> list[tuple]:
    """Measure the walk between a first and second ride, and drop trips it would miss."""
    if not options:
        return []
    offs = sorted({rides[0].alight for rides, _ in options})
    ons = sorted({rides[1].board for rides, _ in options})
    at = {
        s["stop_id"]: (s["lat"], s["lon"])
        for s in await fetch_all(pool, STOPS_BY_ID, (params["v"], [*offs, *ons]))
    }
    found = await walking.distances(request, [at[s] for s in offs], [at[s] for s in ons])
    kept = []
    for rides, walks in options:
        first, second = rides[:2]
        changes = walks.changes
        # Walks between rides are kept as straight lines, so undo the allowance for corners.
        if (metres := found[offs.index(first.alight)][ons.index(second.board)]) is not None:
            changes = (metres / WALK_DETOUR, *changes[1:])
        ready = first.arr + params["late"] + params["min_xfer"]
        ready += walk_seconds(changes[0], params["speed"])
        on_foot = walks.from_last + sum(walk_seconds(m, params["speed"]) for m in changes)
        if ready <= second.dep and on_foot <= params["max_walk"]:
            kept.append((rides, Walks(0, walks.from_last, changes)))
    return kept


def bus_stop_near(
    bus: dict,
    end: tuple,
    known: list,
    wishes: Wishes,
) -> list[dict]:
    """The rider's own bus's closest stop to the destination, or the one they chose.

    Busy areas have so many stops that it may not be among the nearest few.
    """
    speed, get_off = wishes.speed, wishes.get_off
    short_walk_s = walk_seconds(WALK_RADIUS_M, speed)
    stops = []
    for s in bus["ahead"]:
        if get_off not in (None, s["sequence"]):
            continue
        if wishes.accessible and s["wheelchair"] is not True:
            continue
        on_foot = walk_seconds(metres_between(s["lat"], s["lon"], *end), speed)
        if on_foot <= (short_walk_s if get_off is None else wishes.max_walk_s):
            stops.append({**{k: s[k] for k in ("stop_id", "lat", "lon")}, "walk_s": on_foot})
    closest = min(stops, key=lambda s: s["walk_s"], default=None)
    if closest is None or any(k["stop_id"] == closest["stop_id"] for k in known):
        return []
    return [closest]


async def end_stops(
    request, version: int, start: tuple, end: tuple, wishes: Wishes, bus: dict | None
) -> tuple[list[dict], list[dict], str | None]:
    """The stops to start from and to end at, or a note on why there are none."""
    pool = request.app.state.pool

    async def near(place: tuple, far_walk_s: int = 0) -> list[dict]:
        return await near_stops(pool, version, *place, wishes.accessible, wishes.speed, far_walk_s)

    if bus:
        origin = [{"stop_id": bus["last"]["stop_id"], "walk_s": 0}]
    else:
        origin = await near(start)
    dest = await near(end)
    if wishes.far:
        # Look farther only at an end with no stops; at both if stops weren't the problem.
        neither_empty = bool(origin and dest)
        if not bus and (neither_empty or not origin):
            origin = await near(start, wishes.max_walk_s)
        if neither_empty or not dest:
            dest = await near(end, wishes.max_walk_s)
    if not origin:
        return [], [], "no_stops_near_start"
    if bus:
        dest += bus_stop_near(bus, end, dest, wishes)
    if not dest:
        return [], [], "no_stops_near_end"
    measured, dest = await measure_walks(
        request, start, end, [] if bus else origin, dest, wishes.far, wishes.speed
    )
    return origin if bus else measured, dest, None


def search_params(
    version: int, day: date, now: datetime, ends: tuple[list, list], wishes: Wishes, bus
) -> dict:
    """What every query of one search is given."""
    now_s = int((now - service_day_origin(day)).total_seconds())
    origin_stops, dest_stops = ends
    return {
        "v": version,
        "day": day,
        "o_stops": [s["stop_id"] for s in origin_stops],
        "o_walk": [s["walk_s"] for s in origin_stops],
        "d_stops": [s["stop_id"] for s in dest_stops],
        "d_walk": [s["walk_s"] for s in dest_stops],
        "now": now_s,
        # A long walk to the stop shouldn't use up the time to look for a bus.
        "board_by": now_s
        + int(BOARD_WITHIN.total_seconds())
        + (wishes.max_walk_s if wishes.far else 0),
        "arrive_by": now_s + int(ARRIVE_WITHIN.total_seconds()),
        "per_route": FIRST_BUSES_PER_ROUTE,
        "xfer_radius": TRANSFER_RADIUS_M,
        "min_xfer": wishes.min_transfer_s,
        "speed": wishes.speed,
        "walk_factor": WALK_DETOUR / wishes.speed,
        "limit": MAX_TRANSFER,
        "max_walk": wishes.max_walk_s,
        "accessible": wishes.accessible,
        "mode": wishes.mode,
        "on_trip": bus and bus["trip_id"],
        "on_sequence": bus and bus["last"]["sequence"],
        "on_route": bus and bus["route_id"],
        "on_direction": bus and bus["direction_id"],
        "get_off": wishes.get_off,
        # A late bus reaches the next connection late. An early one may wait, so don't count on it.
        "late": max(0, bus["late"]) if bus else 0,
    }


def rest_of_ride(bus: dict, get_off: int | None) -> list[dict]:
    """The ride the rider is on, to each stop where they could leave it."""
    return [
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


async def find_trips(
    request, services: sql.Composed, params: dict, bus: dict | None
) -> list[tuple[list[Ride], Walks]]:
    """Rides that make the trip: direct, with one change, then longer ones if those are few."""
    pool = request.app.state.pool
    prefix = sql.SQL(_ENDS + (_ABOARD if bus else _BOARD)).format(services=services)

    async def search(query: str, stop: str) -> list[dict]:
        ending = sql.SQL(query).format(**_plain(_RIDING if bus else _STARTING, stop))
        # Trips differ too much in their stops and connections to share one query plan.
        return await fetch_all(pool, prefix + ending, params, False if bus else None)

    direct = await search(_DIRECT, "a")
    # Fastest bus per route and direction.
    best: dict[tuple, dict] = {}
    for r in sorted(direct, key=lambda r: (r["arr1"] + r["walk_from"], r["walk_to"])):
        best.setdefault((r["route1"], r["dir1"]), r)
    direct = list(best.values())[:MAX_DIRECT]
    transfer = await search(_TRANSFER, "x")
    trips = [
        (rides, Walks(r["walk_to"], r["walk_from"], ()))
        for r, rides in zip(direct, ride_rows(direct, 1), strict=True)
    ] + [
        (rides, Walks(r["walk_to"], r["walk_from"], (r["xfer_m"],)))
        for r, rides in zip(transfer, ride_rows(transfer, 2), strict=True)
    ]

    riding = rest_of_ride(bus, params["get_off"]) if bus else None
    if bus and len(trips) < 3:
        more = await after_getting_off(request, pool, services, params, riding)
        # Extra rides or walking are only worth it to arrive sooner.
        soonest = min(map(arrival, trips), default=None)
        trips += [t for t in more if soonest is None or arrival(t) < soonest]
    if len(trips) < (1 if bus else 3):
        on_foot = partial(walk_seconds, speed=params["speed"])
        for _, path, last_walk in await longer_paths(pool, services, params, on_foot, riding):
            trips.append((list(path.rides), Walks(path.initial, last_walk, path.changes)))
    return trips


async def plan_day(
    request,
    day: date,
    now: datetime,
    start: tuple,
    end: tuple,
    wishes: Wishes,
    bus: dict | None = None,
) -> dict:
    """Options on one service day's schedule, or a note on why there are none.

    With `bus`, the rider is already on it, and `start` is only where it is now.
    """
    pool = request.app.state.pool
    version = await version_for_day(pool, day)
    if version is None:
        return {"options": [], "note": "no_schedule"}
    *ends, note = await end_stops(request, version, start, end, wishes, bus)
    if note:
        return {"options": [], "note": note}
    params = search_params(version, day, now, ends, wishes, bus)
    services = services_cte(day) + sql.SQL(_ELIGIBLE)
    trips = await find_trips(request, services, params, bus)
    if not trips:
        return {"options": [], "note": "no_buses"}
    details = await ride_details(pool, services, params, [r for rides, _ in trips for r in rides])
    return {"options": describe(details, trips, now, params["speed"], bus), "note": None}


@dataclass(frozen=True)
class RideDetails:
    """Everything shown about a search's rides. The lists are numbered from 1, in ride order."""

    day: date
    stops: dict[str, dict]
    trips: dict[str, dict]
    gaps: dict[int, int | None]  # seconds until the next bus on the same route
    paths: dict[int, list]
    segments: dict[int, list]  # each point of the path's stop, and when it's due there

    def at(self, secs: int) -> datetime:
        return service_day_origin(self.day) + timedelta(seconds=secs)

    def place(self, stop_id: str) -> dict:
        return dict(self.stops.get(stop_id, {"stop_id": stop_id, "name": None, "code": None}))

    def leg(self, n: int, ride: Ride) -> dict:
        """The search's nth ride, as one step of a trip."""
        trip = self.trips.get(ride.trip_id, {})
        path = self.paths.get(n, [])
        start = trip.get("start_secs")
        shown = ("route_id", "direction_id", "headsign", "route_type", "wheelchair", "last_stop")
        return {
            "type": "bus",
            "trip_id": ride.trip_id,
            **{k: trip.get(k) for k in shown},
            "next_departure_gap_s": self.gaps.get(n),
            "_day": self.day,
            "_start": None if start is None else self.at(start),
            "board": {
                **self.place(ride.board),
                "sequence": ride.board_seq,
                "at": self.at(ride.dep),
            },
            "alight": {
                **self.place(ride.alight),
                "sequence": ride.alight_seq,
                "at": self.at(ride.arr),
            },
            "stops": max(len(path) - 1, 1),
            "path": path,
            "_segments": self.segments.get(n, []),
        }


async def ride_details(
    pool, services: sql.Composed, params: dict, rides: list[Ride]
) -> RideDetails:
    v, day = params["v"], params["day"]
    stop_ids = list({stop for r in rides for stop in (r.board, r.alight)})
    trip_ids = list({r.trip_id for r in rides})
    stops = await fetch_all(pool, STOPS_BY_ID, (v, stop_ids))
    trips = await fetch_all(pool, TRIPS_BY_ID, (v, trip_ids))
    of_each = {
        "trips": [r.trip_id for r in rides],
        "boards": [r.board for r in rides],
        "ends": [r.alight for r in rides],
        "deps": [r.dep for r in rides],
        "lo": [r.board_seq for r in rides],
        "hi": [r.alight_seq for r in rides],
    }
    backups = await fetch_all(
        pool, sql.SQL(BACKUPS).format(services=services), {**params, **of_each}
    )
    details = RideDetails(
        day=day,
        stops={s["stop_id"]: s for s in stops},
        trips={t["trip_id"]: t for t in trips},
        gaps={b["i"]: b["gap_s"] for b in backups},
        paths={},
        segments={},
    )
    for p in await fetch_all(pool, RIDE_PATHS, {"v": v, **of_each}):
        due = None if p["secs"] is None else details.at(p["secs"])
        details.segments.setdefault(p["i"], []).append((p["stop_id"], due))
        details.paths.setdefault(p["i"], []).append([p["lat"], p["lon"]])
    return details


def describe(
    details: RideDetails,
    trips: list[tuple[list[Ride], Walks]],
    now: datetime,
    speed: float,
    bus: dict | None,
) -> list[dict]:
    """Each trip as the rider sees it: its steps in order, with places, times and paths."""
    options = []
    n = 0
    for rides, walks in trips:
        first = rides[0]
        legs: list[dict] = []
        if not bus:
            to = details.place(first.board)
            legs.append({"type": "walk", "to": to, "duration_s": walks.to_first})
        for i, ride in enumerate(rides):
            n += 1
            if i:
                metres = walks.changes[i - 1]
                legs.append(
                    {
                        "type": "walk",
                        "to": details.place(ride.board),
                        "distance_m": round(metres),
                        "duration_s": walk_seconds(metres, speed),
                        "transfer": True,
                    }
                )
            legs.append(details.leg(n, ride))
        if bus:
            # The ride is under way: draw it from where the bus is.
            legs[0]["on_board"] = True
            legs[0]["path"] = [[bus["lat"], bus["lon"]], *legs[0]["path"][1:]]
        legs.append({"type": "walk", "to": None, "duration_s": walks.from_last})
        options.append(
            {
                "transfers": len(rides) - 1,
                "leave_at": now if bus else details.at(first.dep - walks.to_first),
                "arrive_at": details.at(arrival((rides, walks))),
                "walk_s": walks.to_first
                + walks.from_last
                + sum(walk_seconds(m, speed) for m in walks.changes),
                "legs": legs,
            }
        )
    return options
