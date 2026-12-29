"""What planned rides are up against: each route's record, and how its buses are doing now."""

import statistics
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from fastapi import Request
from redis.exceptions import RedisError

from app.api import trips
from app.api.live import current_mode, current_vehicles, newest_by_trip
from app.api.reliability import ROUTE_TOTALS, card, current_service_day, route_names
from app.api.schedule import fetch_all
from app.service_days import SERVICE_DOW, UNUSUAL_DAYS, unusual_params

NOT_TRACKING_WITHIN = timedelta(minutes=15)
HISTORY_DAYS = 30
RECORD_SHOWN = (
    "grade",
    "judged",
    "showed_up_pct",
    "on_time_pct",
    "ghost_pct",
    "typical_delay_s",
)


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


async def route_records(pool, route_ids: list[str], now: datetime) -> dict[str, dict]:
    """Each route's report card for the last month, where there is one."""
    since = current_service_day(now) - timedelta(days=HISTORY_DAYS)
    rows = await fetch_all(
        pool,
        ROUTE_TOTALS.format(route_filter="AND o.route_id = ANY(%(routes)s)"),
        {"since": since, "routes": route_ids},
    )
    return {r["route_id"]: card(r, 0) for r in rows}


@dataclass
class OnTheRoad:
    """The buses out right now, and what's known about each."""

    mode: str  # how fresh the live data is; "down" when there is none
    by_trip: dict[str, dict] = field(default_factory=dict)
    delays: dict[str, int] = field(default_factory=dict)  # these three by vehicle
    issues: dict[str, dict] = field(default_factory=dict)
    not_moving: dict[str, str] = field(default_factory=dict)

    @classmethod
    async def load(cls, request: Request) -> "OnTheRoad":
        mode = await current_mode(request.app.state.redis)
        if mode == "down":
            return cls(mode)
        try:
            by_trip = newest_by_trip(await current_vehicles(request.app.state))
            snapshot = await trips.vehicle_delays(request)
        except RedisError:
            return cls("down")
        return cls(
            mode,
            by_trip,
            snapshot["delays"],
            snapshot.get("issues", {}),
            snapshot.get("not_moving", {}),
        )

    def routes(self) -> set[str]:
        return {v.get("route_id") for v in self.by_trip.values()}

    def routes_heard_from(self, now: datetime) -> set[str]:
        """Routes with a bus that sent its position in the last 90 seconds."""
        return {
            v.get("route_id")
            for v in self.by_trip.values()
            if timedelta(0) <= now - datetime.fromisoformat(v["gps_ts"]) <= timedelta(seconds=90)
        }

    def typical_delays(self) -> dict[tuple, int]:
        """How late each route and direction is running right now, from its buses on the road."""
        running: dict[tuple, list[int]] = {}
        for v in self.by_trip.values():
            if v["vehicle_id"] in self.delays:
                key = (v.get("route_id"), v.get("direction_id"))
                running.setdefault(key, []).append(self.delays[v["vehicle_id"]])
        return {key: round(statistics.median(delays)) for key, delays in running.items()}

    def status(self, leg: dict, tracked: bool, now: datetime) -> str:
        """Whether the ride's bus is on the road. `tracked`: its route reports positions."""
        if leg["trip_id"] in self.by_trip:
            return "tracking"
        if self.mode == "down":
            return "unknown"
        if not tracked:
            return "untracked"
        if leg["board"]["at"] - now <= NOT_TRACKING_WITHIN:
            return "not_tracking"  # due soon but no bus on the road for it
        return "scheduled"

    def about(self, trip_id: str, now: datetime) -> dict:
        """The trip's own bus: where it was last heard from, how late, and any trouble."""
        vehicle = self.by_trip.get(trip_id)
        if not vehicle:
            return {"gps_age_s": None, "vehicle_id": None, "delay_s": None}
        vehicle_id = vehicle["vehicle_id"]
        age = (now - datetime.fromisoformat(vehicle["gps_ts"])).total_seconds()
        found = {
            "gps_age_s": max(0, round(age)),
            "vehicle_id": vehicle_id,
            "delay_s": self.delays.get(vehicle_id),
        }
        issue = self.issues.get(vehicle_id)
        if issue and issue["trip_id"] == trip_id:
            found["ghost_reason"] = issue["reason"]
        elif self.not_moving.get(vehicle_id) == trip_id:
            found["not_moving"] = True
        return found


def due_but_unseen(leg: dict, start: datetime | None, now: datetime) -> bool:
    """A bus that should be under way and at the stop in minutes, with no sign of it."""
    return (
        leg["live"]["status"] == "not_tracking"
        and leg["route_type"] == 3
        and start is not None
        and now - start >= timedelta(minutes=5)
        and timedelta(0) <= leg["board"]["at"] - now <= timedelta(minutes=5)
    )


async def add_reliability(request: Request, options: list[dict], now: datetime) -> str:
    """Each bus leg's route record and live state. Returns the live-data mode."""
    pool = request.app.state.pool
    bus_legs = [leg for o in options for leg in o["legs"] if leg["type"] == "bus"]
    route_ids = list({leg["route_id"] for leg in bus_legs if leg["route_id"]})
    names = await route_names(pool, route_ids)
    await add_stop_history(pool, bus_legs, now)
    records = await route_records(pool, route_ids, now)
    road = await OnTheRoad.load(request)
    # Some routes (most city trolleys) never report positions; no bus on the road for them
    # is normal, not a warning sign.
    tracked = set(records) | road.routes()
    # A missing ping alone is not evidence of a no-show. Require a healthy feed,
    # another recent vehicle on the route and a trip already due to be underway.
    heard_from = road.routes_heard_from(now) if road.mode == "live" else set()
    running_late = road.typical_delays()
    suspects = []

    for leg in bus_legs:
        service_day, start = leg.pop("_day", None), leg.pop("_start", None)
        route_id = leg.pop("route_id")
        leg["route"] = names.get(route_id, {"route_id": route_id})
        record = records.get(route_id)
        leg["record"] = (
            {k: record[k] for k in RECORD_SHOWN} if record and record["judged"] else None
        )
        leg["live"] = {
            "status": road.status(leg, route_id in tracked, now),
            "route_running_late_s": running_late.get((route_id, leg["direction_id"])),
            **road.about(leg["trip_id"], now),
        }
        if route_id in heard_from and due_but_unseen(leg, start, now):
            suspects.append((leg, service_day, start))

    if suspects:
        await flag_no_shows(pool, suspects, now)
    return road.mode


async def flag_no_shows(pool, suspects: list[tuple], now: datetime) -> None:
    """Mark the suspected rides whose bus hasn't been seen since around its start.

    A bus seen earlier may simply have lost its GPS connection.
    """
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
