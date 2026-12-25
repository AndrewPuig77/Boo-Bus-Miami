"""What planned rides are up against: each route's record, and how its buses are doing now."""

import statistics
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
        try:
            vehicles = await current_vehicles(request.app.state)
            by_trip = newest_by_trip(vehicles)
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
        await flag_no_shows(pool, suspects, now)
    return mode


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
