"""Bounded timetable search for longer journeys when simple routes are scarce."""

from dataclasses import dataclass, replace
from typing import NamedTuple

from psycopg import sql

from app.api.schedule import fetch_all

# Keep the earliest arrival at each stop in each round. Limit the number of stops
# expanded (too few, and a busy area crowds out the farther stops a trip needs), and board
# at most one vehicle per route/direction per stop.
FRONTIER_LIMIT = 2000
RESULT_LIMIT = 6

_ROUND = """
WITH {services},
starts AS (
    SELECT * FROM unnest(%(ids)s::text[], %(ready)s::int[]) AS p(stop_id, ready)
),
departures AS (
    SELECT DISTINCT ON (p.stop_id, t.route_id, t.direction_id)
           p.stop_id AS board, t.route_id, t.trip_id, st.stop_sequence AS seq,
           coalesce(st.departure_secs, st.arrival_secs) AS dep
    FROM starts p
    JOIN stop_times st ON st.feed_version_id = %(v)s AND st.stop_id = p.stop_id
    JOIN eligible t ON t.feed_version_id = st.feed_version_id AND t.trip_id = st.trip_id
    JOIN services ON services.service_id = t.service_id
    WHERE coalesce(st.departure_secs, st.arrival_secs) BETWEEN p.ready AND %(until)s
    ORDER BY p.stop_id, t.route_id, t.direction_id, dep, st.stop_sequence
),
rides AS (
    SELECT DISTINCT ON (trip_id) * FROM departures ORDER BY trip_id, dep, seq
)
SELECT r.*, x.stop_id AS alight, x.stop_sequence AS last_seq,
       coalesce(x.arrival_secs, x.departure_secs) AS arr
FROM rides r
JOIN stop_times x ON x.feed_version_id = %(v)s AND x.trip_id = r.trip_id
    AND x.stop_sequence > r.seq
WHERE coalesce(x.arrival_secs, x.departure_secs) BETWEEN r.dep AND %(arrive_by)s
ORDER BY arr
"""

# The stops within a short walk of each of these, itself included.
NEIGHBORS = """
SELECT a.stop_id AS origin, b.stop_id, ST_Distance(a.geom, b.geom) AS metres
FROM stops a
JOIN stops b ON b.feed_version_id = a.feed_version_id
    AND ST_DWithin(a.geom, b.geom, %(xfer_radius)s)
WHERE a.feed_version_id = %(v)s AND a.stop_id = ANY(%(ids)s)
  AND (NOT %(accessible)s OR (a.wheelchair AND b.wheelchair))
"""


class Ride(NamedTuple):
    """One ride on one bus or train. Times are seconds from the service day's origin."""

    trip_id: str
    board: str  # stop ids, and their places in the trip
    board_seq: int
    dep: int
    alight: str
    alight_seq: int
    arr: int


class Walks(NamedTuple):
    """The walking around a trip's rides."""

    to_first: int  # seconds
    from_last: int  # seconds
    changes: tuple  # metres, one for each change


@dataclass(frozen=True)
class Path:
    """How a stop was reached, and when the rider is ready to board there."""

    ready: int
    walk: int
    initial: int
    rides: tuple = ()
    routes: tuple = ()
    changes: tuple = ()

    def riding(self, row: dict, late: int) -> "Path":
        """This path with one more ride, up to where the rider gets off."""
        return replace(
            self,
            ready=row["arr"] + late,
            rides=(*self.rides, ride_from(row)),
            routes=(*self.routes, row["route_id"]),
        )

    def walking(self, seconds: int, metres: float, min_transfer_s: int) -> "Path":
        """This path with the walk to the next stop."""
        return replace(
            self,
            ready=self.ready + min_transfer_s + seconds,
            walk=self.walk + seconds,
            changes=(*self.changes, metres),
        )


def ride_from(row: dict) -> Ride:
    """The ride in a row like _ROUND's."""
    return Ride(*(row[k] for k in ("trip_id", "board", "seq", "dep", "alight", "last_seq", "arr")))


async def longer_paths(pool, services, params, walk_seconds, aboard=None):
    """Search up to four rides. Times are seconds from the GTFS service-day origin.

    `aboard` is the ride the traveler is already on, as rows like _ROUND's.
    """
    targets = dict(zip(params["d_stops"], params["d_walk"], strict=True))
    frontier = {
        stop: Path(params["now"] + walk, walk, walk)
        for stop, walk in zip(params["o_stops"], params["o_walk"], strict=True)
        if walk <= params["max_walk"]
    }
    results = {}
    query = sql.SQL(_ROUND).format(services=services)
    for depth in range(1, 5):
        if not frontier:
            break
        if aboard and depth == 1:
            rows = aboard
        else:
            rows = await fetch_all(
                pool,
                query,
                {
                    **params,
                    "ids": list(frontier),
                    "ready": [p.ready for p in frontier.values()],
                    "until": params["board_by"] if depth == 1 else params["arrive_by"],
                },
            )
        late = params["late"] if depth == 1 else 0
        reached: dict[str, Path] = {}
        for row in rows:
            base = frontier[row["board"]]
            if row["route_id"] in base.routes:
                continue
            end = row["alight"]
            path = base.riding(row, late)
            if end in targets:
                last = targets[end]
                if depth >= 3 and path.walk + last <= params["max_walk"]:
                    arrival = path.ready + last
                    if path.routes not in results or arrival < results[path.routes][0]:
                        results[path.routes] = (arrival, path, last)
                continue
            if end not in reached or path.ready < reached[end].ready:
                reached[end] = path
        if depth == 4 or not reached:
            break
        ids = sorted(reached, key=lambda k: reached[k].ready)[:FRONTIER_LIMIT]
        neighbors = await fetch_all(pool, NEIGHBORS, {**params, "ids": ids})
        candidates: dict[str, Path] = {}
        for row in neighbors:
            base = reached[row["origin"]]
            path = base.walking(walk_seconds(row["metres"]), row["metres"], params["min_xfer"])
            if path.walk > params["max_walk"]:
                continue
            stop = row["stop_id"]
            if stop not in candidates or path.ready < candidates[stop].ready:
                candidates[stop] = path
        chosen = sorted(candidates, key=lambda k: candidates[k].ready)[:FRONTIER_LIMIT]
        frontier = {stop: candidates[stop] for stop in chosen}
    return sorted(results.values(), key=lambda item: item[0])[:RESULT_LIMIT]
