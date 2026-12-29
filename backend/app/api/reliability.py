"""Reliability results from the detection job: how buses actually performed.

- /api/today: the latest day's outcomes.
- /api/report-cards and /api/routes/{id}/report: graded route report cards.
- /api/stops/{id}/departures: upcoming buses at a stop with the range they usually
  arrive in, how often that trip slot fails to show up, and its live status.
"""

from datetime import date, datetime, timedelta

from fastapi import APIRouter, HTTPException, Query, Request
from redis.exceptions import RedisError

from app.api.live import current_mode, current_vehicles, newest_by_trip, utcnow
from app.api.schedule import ACTIVE_VERSION, fetch_all, version_for_day
from app.service_days import (
    SERVICE_DOW,
    TZ,
    UNUSUAL_DAYS,
    departures_query,
    service_day_origin,
    unusual_params,
)

router = APIRouter()

# Trips we could not judge (our own collection had a gap) are left out of every rate.
JUDGED = "status <> 'no_data'"
# Two buses can bunch, separate and bunch again: that's still one pair.
BUNCHED_PAIRS = "count(DISTINCT (service_date, lead_trip_id, trip_id))"
MIN_TRIPS_FOR_RANKING = 5
MIN_TRIPS_FOR_GRADE = 20
GRADES = [(90, "A"), (80, "B"), (70, "C"), (60, "D")]

# Arrival ranges: past arrivals at the same stop, route and direction, on the same kind
# of day, within an hour of the same time. The range is the 10th to 90th percentile.
HISTORY_DAYS = 28
TIME_WINDOW_S = 3600
MIN_SAMPLES = 5
DEPARTURES_AHEAD = timedelta(minutes=90)
DEPARTURES_BEHIND = timedelta(minutes=10)
# A bus this late stays listed while live data shows it still has to reach the stop.
LATE_BEHIND = timedelta(minutes=60)
MAX_LATE = 3
MAX_DEPARTURES = 8

DAY_TYPE = f"CASE {SERVICE_DOW} WHEN 6 THEN 'saturday' WHEN 7 THEN 'sunday' ELSE 'weekday' END"


def day_type(day: date, unusual: list[dict]) -> str:
    """Which kind of schedule runs that day: a holiday can run Sunday's."""
    dow = {r["date"]: r["isodow"] for r in unusual}.get(day, day.isoweekday())
    return {6: "saturday", 7: "sunday"}.get(dow, "weekday")


def current_service_day(now: datetime) -> date:
    """Before 3am, buses are still running the previous day's late trips."""
    return (now.astimezone(TZ) - timedelta(hours=3)).date()


def pct(part: float, whole: float) -> float | None:
    return round(100 * part / whole, 1) if whole else None


def grade(showed_up_pct: float | None, on_time_pct: float | None, judged: int) -> dict:
    """Equal parts "did the bus come" and "was it on time"."""
    if judged < MIN_TRIPS_FOR_GRADE or showed_up_pct is None or on_time_pct is None:
        return {"grade": None, "score": None}
    score = round((showed_up_pct + on_time_pct) / 2, 1)
    letter = next((g for floor, g in GRADES if score >= floor), "F")
    return {"grade": letter, "score": score}


@router.get("/api/today")
async def today(request: Request) -> dict:
    """The latest service day with judged trips: outcomes, on-time rate, worst routes."""
    pool = request.app.state.pool
    rows = await fetch_all(
        pool, f"SELECT max(service_date) AS day FROM trip_outcomes WHERE {JUDGED}"
    )
    day = rows[0]["day"]
    if day is None:
        return {"service_date": None}

    summary = (
        await fetch_all(
            pool,
            """
            SELECT count(*) FILTER (WHERE status = 'completed') AS completed,
                   count(*) FILTER (WHERE status = 'partial')   AS partial,
                   count(*) FILTER (WHERE status = 'canceled')  AS canceled,
                   count(*) FILTER (WHERE status = 'ghost')     AS ghost,
                   count(*) FILTER (WHERE status = 'no_data')   AS no_data,
                   sum(stops_on_time) FILTER (WHERE status <> 'no_data')  AS stops_on_time,
                   sum(stops_observed) FILTER (WHERE status <> 'no_data') AS stops_observed,
                   max(computed_at)    AS updated_at
            FROM trip_outcomes WHERE service_date = %s
            """,
            (day,),
        )
    )[0]
    bunching = await fetch_all(
        pool, f"SELECT {BUNCHED_PAIRS} AS n FROM bunching_events WHERE service_date = %s", (day,)
    )
    worst = await fetch_all(
        pool,
        f"""
        SELECT o.route_id, r.short_name, r.long_name, r.color, r.text_color,
               count(*) AS trips,
               count(*) FILTER (WHERE status = 'ghost')    AS ghost,
               count(*) FILTER (WHERE status = 'canceled') AS canceled
        FROM trip_outcomes o
        JOIN routes r ON r.feed_version_id = o.feed_version_id AND r.route_id = o.route_id
        WHERE o.service_date = %s AND {JUDGED}
        GROUP BY o.route_id, r.short_name, r.long_name, r.color, r.text_color
        HAVING count(*) >= %s
           AND count(*) FILTER (WHERE status IN ('ghost', 'canceled')) > 0
        ORDER BY count(*) FILTER (WHERE status IN ('ghost', 'canceled'))::float / count(*) DESC,
                 count(*) DESC
        LIMIT 5
        """,
        (day, MIN_TRIPS_FOR_RANKING),
    )

    observed = summary.pop("stops_observed") or 0
    on_time = summary.pop("stops_on_time") or 0
    updated_at = summary.pop("updated_at")
    return {
        "service_date": day.isoformat(),
        "updated_at": updated_at.isoformat() if updated_at else None,
        "trips": summary,
        "on_time_pct": pct(on_time, observed),
        "bunching_events": bunching[0]["n"],
        "worst_routes": [
            {**r, "missed_pct": pct(r["ghost"] + r["canceled"], r["trips"])} for r in worst
        ],
    }


# Per-route totals over a period; reused by the list and the single card.
ROUTE_TOTALS = f"""
SELECT o.route_id,
       count(*) FILTER (WHERE {JUDGED})              AS judged,
       count(*) FILTER (WHERE status = 'completed')  AS completed,
       count(*) FILTER (WHERE status = 'partial')    AS partial,
       count(*) FILTER (WHERE status = 'canceled')   AS canceled,
       count(*) FILTER (WHERE status = 'ghost')      AS ghost,
       count(*) FILTER (WHERE status = 'no_data')    AS no_data,
       coalesce(sum(stops_on_time) FILTER (WHERE {JUDGED}), 0)  AS stops_on_time,
       coalesce(sum(stops_observed) FILTER (WHERE {JUDGED}), 0) AS stops_observed,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY median_delay_s)
           FILTER (WHERE status IN ('completed', 'partial')) AS typical_delay_s,
       count(DISTINCT service_date) FILTER (WHERE {JUDGED}) AS days
FROM trip_outcomes o
WHERE o.service_date > %(since)s {{route_filter}}
GROUP BY o.route_id
"""


def card(row: dict, bunching: int) -> dict:
    judged = row["judged"]
    showed_up = pct(row["completed"] + row["partial"], judged)
    on_time = pct(row["stops_on_time"], row["stops_observed"])
    delay = row["typical_delay_s"]
    return {
        "route_id": row["route_id"],
        "days": row["days"],
        "trips": {k: row[k] for k in ("completed", "partial", "canceled", "ghost", "no_data")},
        "judged": judged,
        "showed_up_pct": showed_up,
        "ghost_pct": pct(row["ghost"], judged),
        "canceled_pct": pct(row["canceled"], judged),
        "on_time_pct": on_time,
        "typical_delay_s": round(delay) if delay is not None else None,
        "bunching_per_100_trips": pct(bunching, row["completed"] + row["partial"]),
        **grade(showed_up, on_time, judged),
    }


async def route_names(pool, route_ids: list[str]) -> dict[str, dict]:
    rows = await fetch_all(
        pool,
        f"""
        SELECT route_id, short_name, long_name, color, text_color FROM routes
        WHERE feed_version_id = {ACTIVE_VERSION} AND route_id = ANY(%s)
        """,
        (route_ids,),
    )
    return {r["route_id"]: r for r in rows}


@router.get("/api/report-cards")
async def report_cards(request: Request, days: int = Query(30, ge=1, le=365)) -> dict:
    """Every tracked route's grade over the last `days` days, worst first."""
    pool = request.app.state.pool
    since = current_service_day(utcnow()) - timedelta(days=days)
    totals = await fetch_all(pool, ROUTE_TOTALS.format(route_filter=""), {"since": since})
    bunching = {
        r["route_id"]: r["n"]
        for r in await fetch_all(
            pool,
            f"SELECT route_id, {BUNCHED_PAIRS} AS n FROM bunching_events "
            "WHERE service_date > %s GROUP BY route_id",
            (since,),
        )
    }
    names = await route_names(pool, [r["route_id"] for r in totals])
    cards = [
        {
            **names.get(r["route_id"], {"route_id": r["route_id"]}),
            **card(r, bunching.get(r["route_id"], 0)),
        }
        for r in totals
        if r["judged"] > 0
    ]
    cards.sort(key=lambda c: (c["score"] is None, c["score"] or 0, -c["judged"]))
    return {"days": days, "since": since.isoformat(), "routes": cards}


@router.get("/api/routes/{route_id}/report")
async def route_report(
    request: Request, route_id: str, days: int = Query(30, ge=1, le=365)
) -> dict:
    """One route's report card, with a day-by-day and hour-by-hour breakdown."""
    pool = request.app.state.pool
    names = await route_names(pool, [route_id])
    if route_id not in names:
        raise HTTPException(404, "unknown route")
    since = current_service_day(utcnow()) - timedelta(days=days)
    params = {"since": since, "route": route_id}

    totals = await fetch_all(
        pool, ROUTE_TOTALS.format(route_filter="AND o.route_id = %(route)s"), params
    )
    bunching = await fetch_all(
        pool,
        f"SELECT {BUNCHED_PAIRS} AS n FROM bunching_events "
        "WHERE route_id = %(route)s AND service_date > %(since)s",
        params,
    )
    breakdown = f"""
        SELECT {{key}} AS key,
               count(*) FILTER (WHERE {JUDGED}) AS judged,
               count(*) FILTER (WHERE status IN ('ghost', 'canceled')) AS missed,
               sum(stops_on_time) FILTER (WHERE {JUDGED}) AS on_time,
               sum(stops_observed) FILTER (WHERE {JUDGED}) AS observed
        FROM trip_outcomes
        WHERE route_id = %(route)s AND service_date > %(since)s
        GROUP BY 1 HAVING count(*) FILTER (WHERE {JUDGED}) > 0 ORDER BY 1
    """
    daily = await fetch_all(pool, breakdown.format(key="service_date"), params)
    hourly = await fetch_all(
        pool,
        breakdown.format(key=f"extract(hour FROM scheduled_start AT TIME ZONE '{TZ.key}')::int"),
        params,
    )

    def rows(items: list[dict], name: str) -> list[dict]:
        return [
            {
                name: r["key"].isoformat() if isinstance(r["key"], date) else r["key"],
                "judged": r["judged"],
                "missed_pct": pct(r["missed"], r["judged"]),
                "on_time_pct": pct(r["on_time"] or 0, r["observed"] or 0),
            }
            for r in items
        ]

    base = {**names[route_id], "since": since.isoformat(), "period_days": days}
    if not totals or totals[0]["judged"] == 0:
        return {**base, "judged": 0, "grade": None, "daily": [], "by_hour": []}
    return {
        **base,
        **card(totals[0], bunching[0]["n"]),
        "daily": rows(daily, "date"),
        "by_hour": rows(hourly, "hour"),
    }


# For each upcoming bus, history from comparable past trips (see HISTORY_DAYS above).
DEPARTURE_HISTORY = f"""
SELECT x.i,
       a.samples, a.p10, a.p50, a.p90,
       o.judged, o.missed
FROM unnest(%(route)s::text[], %(direction)s::int[], %(tod)s::time[], %(start_tod)s::time[])
     WITH ORDINALITY AS x(route_id, direction_id, tod, start_tod, i)
CROSS JOIN LATERAL (
    SELECT count(*) AS samples,
           percentile_cont(0.1) WITHIN GROUP (ORDER BY delay_s) AS p10,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY delay_s) AS p50,
           percentile_cont(0.9) WITHIN GROUP (ORDER BY delay_s) AS p90
    FROM stop_arrivals sa
    WHERE sa.stop_id = %(stop)s AND sa.route_id = x.route_id
      AND sa.direction_id IS NOT DISTINCT FROM x.direction_id
      AND sa.service_date >= %(since)s
      AND {DAY_TYPE.format(col="sa.service_date")} = %(day_type)s
      AND abs(extract(epoch FROM (sa.scheduled_at AT TIME ZONE 'America/New_York')::time - x.tod))
          <= %(window)s
) a
CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE {JUDGED}) AS judged,
           count(*) FILTER (WHERE status IN ('ghost', 'canceled')) AS missed
    FROM trip_outcomes t
    WHERE t.route_id = x.route_id AND t.direction_id IS NOT DISTINCT FROM x.direction_id
      AND t.service_date >= %(since)s
      AND {DAY_TYPE.format(col="t.service_date")} = %(day_type)s
      AND abs(extract(epoch FROM (t.scheduled_start AT TIME ZONE 'America/New_York')::time
                                 - x.start_tod)) <= %(window)s
) o
"""


async def scheduled_at_stop(
    pool, stop_id: str, route_id: str | None, live: dict[str, dict], now: datetime
) -> list[dict]:
    """The next buses due at a stop, after any late ones still on their way to it."""
    upcoming: list[dict] = []
    late: list[dict] = []
    # Yesterday's service day too: its trips can run past midnight.
    local_today = now.astimezone(TZ).date()
    for day in (local_today - timedelta(days=1), local_today):
        version = await version_for_day(pool, day)
        if version is None:
            continue
        origin = service_day_origin(day)
        query = departures_query(day, by_route=bool(route_id))
        params = {"v": version, "day": day, "stop": stop_id, "route": route_id}
        due = int((now - DEPARTURES_BEHIND - origin).total_seconds())
        until = int((now + DEPARTURES_AHEAD - origin).total_seconds())
        rows = await fetch_all(
            pool, query, {**params, "lo": due, "hi": until, "limit": MAX_DEPARTURES}
        )
        overdue = []
        if live:
            span = int((LATE_BEHIND - DEPARTURES_BEHIND).total_seconds())
            for r in await fetch_all(
                pool, query, {**params, "lo": due - span, "hi": due - 1, "limit": 500}
            ):
                next_stop = live.get(r["trip_id"], {}).get("current_stop_sequence")
                if next_stop is not None and next_stop <= r["stop_sequence"]:
                    overdue.append(r)
        for r in rows + overdue:
            r["service_date"] = day
            r["scheduled_at"] = origin + timedelta(seconds=r.pop("secs"))
            r["scheduled_start"] = origin + timedelta(seconds=r.pop("start_secs"))
        upcoming.extend(rows)
        late.extend(overdue)
    upcoming.sort(key=lambda r: r["scheduled_at"])
    late.sort(key=lambda r: r["scheduled_at"])
    return late[-MAX_LATE:] + upcoming[:MAX_DEPARTURES]


async def departure_history(
    pool, stop_id: str, buses: list[dict], unusual: list[dict], now: datetime
) -> dict[int, dict]:
    """How comparable past trips did, for each bus by its place in the list, from 1."""
    rows = await fetch_all(
        pool,
        DEPARTURE_HISTORY,
        {
            "route": [d["route_id"] for d in buses],
            "direction": [d["direction_id"] for d in buses],
            "tod": [d["scheduled_at"].astimezone(TZ).time() for d in buses],
            "start_tod": [d["scheduled_start"].astimezone(TZ).time() for d in buses],
            "stop": stop_id,
            "since": current_service_day(now) - timedelta(days=HISTORY_DAYS),
            "day_type": day_type(buses[0]["service_date"], unusual),
            **unusual_params(unusual),
            "window": TIME_WINDOW_S,
        },
    )
    return {r["i"]: r for r in rows}


async def canceled_trips(pool, buses: list[dict]) -> set[tuple[date, str]]:
    rows = await fetch_all(
        pool,
        "SELECT service_date, trip_id FROM trip_status "
        "WHERE service_date = ANY(%s) AND trip_id = ANY(%s) AND status = 'canceled'",
        (list({d["service_date"] for d in buses}), [d["trip_id"] for d in buses]),
    )
    return {(r["service_date"], r["trip_id"]) for r in rows}


def usual_arrival(scheduled: datetime, history: dict) -> dict:
    """The range a bus usually arrives in, and how often its slot has no bus."""
    enough = (history.get("samples") or 0) >= MIN_SAMPLES

    def usually(percentile: str) -> str | None:
        if not enough:
            return None
        return (scheduled + timedelta(seconds=history[percentile])).isoformat()

    return {
        "samples": history.get("samples") or 0,
        "early": usually("p10"),
        "typical": usually("p50"),
        "late": usually("p90"),
        "trips_judged": history.get("judged") or 0,
        "missed_pct": pct(history.get("missed") or 0, history.get("judged") or 0),
    }


@router.get("/api/stops/{stop_id}/departures")
async def departures(request: Request, stop_id: str, route_id: str | None = None) -> dict:
    """Upcoming scheduled buses at a stop, with the range each usually arrives in."""
    pool = request.app.state.pool
    stop = await fetch_all(
        pool,
        f"""
        SELECT stop_id, name, code FROM stops
        WHERE feed_version_id = {ACTIVE_VERSION} AND stop_id = %s
        """,
        (stop_id,),
    )
    if not stop:
        raise HTTPException(404, "unknown stop")

    now = utcnow()
    # Fallback mode: with live data down, schedule and history still answer the question,
    # but "not tracking" would wrongly suggest the bus isn't coming.
    mode = await current_mode(request.app.state.redis)
    live: dict[str, dict] = {}
    if mode != "down":
        try:
            live = newest_by_trip(await current_vehicles(request.app.state))
        except RedisError:
            mode = "down"
    buses = await scheduled_at_stop(pool, stop_id, route_id, live, now)
    if not buses:
        return {"stop": stop[0], "server_time": now.isoformat(), "departures": []}

    unusual = await fetch_all(pool, UNUSUAL_DAYS)
    history = await departure_history(pool, stop_id, buses, unusual, now)
    canceled = await canceled_trips(pool, buses)
    names = await route_names(pool, list({d["route_id"] for d in buses}))

    def live_state(bus: dict) -> dict:
        vehicle = live.get(bus["trip_id"])
        if (bus["service_date"], bus["trip_id"]) in canceled:
            status = "canceled"
        elif vehicle:
            status = "tracking"
        else:
            status = "unknown" if mode == "down" else "not_tracking"
        return {
            "status": status,
            "vehicle_id": vehicle["vehicle_id"] if vehicle else None,
            "gps_ts": vehicle["gps_ts"] if vehicle else None,
        }

    return {
        "stop": stop[0],
        "server_time": now.isoformat(),
        "day_type": day_type(buses[0]["service_date"], unusual),
        "mode": mode,
        "departures": [
            {
                "trip_id": d["trip_id"],
                "route": names.get(d["route_id"], {"route_id": d["route_id"]}),
                "direction_id": d["direction_id"],
                "headsign": d["headsign"],
                "scheduled_at": d["scheduled_at"].isoformat(),
                "live": live_state(d),
                "history": usual_arrival(d["scheduled_at"], history.get(i, {})),
            }
            for i, d in enumerate(buses, start=1)
        ],
    }
