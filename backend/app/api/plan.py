"""Trip planner: which buses get you from one place to another, with up to three transfers.

/api/plan gives the best trips leaving in the next 90 minutes, each as its steps in order
(walking and up to four rides), with how each bus is doing now and how its route has done
lately.

Planning runs on the timetable. A trip that looks fast on a route whose buses often don't
show up is marked as such, which is the point of planning here instead of anywhere else.
"""

from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request

from app.api import aboard, walking
from app.api.live import utcnow
from app.api.trip_record import add_reliability
from app.api.trip_search import MAX_WALK_S, Wishes, plan_day
from app.api.walking import WALK_SPEEDS_MS, path_seconds, walk_seconds
from app.detection.geometry import metres_between
from app.service_days import TZ

router = APIRouter()

TOO_CLOSE_M = 400  # closer than this, walking beats waiting for a bus
# The hour by which yesterday's last trips are over: some start after 4am and end near 6.
LATE_TRIPS_UNTIL = 6
MIN_TRANSFER_S = 120  # time to get off one bus and be ready for the next
ROOMY_TRANSFER_S = 420  # the same, for riders who asked for more time


async def direct_walk_s(request: Request, start: tuple, end: tuple, speed: float) -> int:
    """The time to walk the whole way, by the real path where it's known."""
    # A canal or highway in between can turn a short hop into a long way round.
    [[metres]] = await walking.distances(request, [start], [end])
    if metres is None:
        return walk_seconds(metres_between(*start, *end), speed)
    return path_seconds(metres, speed)


def finish(request: Request, option: dict, now: datetime) -> None:
    """Add the arrival forecasts and turn times into text."""
    for ride in option["legs"]:
        if ride["type"] == "bus":
            request.app.state.forecast.apply(ride, now)
            for stop in (ride["board"], ride["alight"]):
                stop["at"] = stop["at"].isoformat()
    for k in ("leave_at", "arrive_at"):
        option[k] = option[k].isoformat()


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
    start, end = (from_lat, from_lon), (to_lat, to_lon)
    straight = metres_between(*start, *end)
    body: dict = {
        "server_time": now.isoformat(),
        "distance_m": round(straight),
        "walk_only_s": walk_seconds(straight, speed),
    }
    if not bus and not accessible and transit == "all" and straight < TOO_CLOSE_M:
        body["walk_only_s"] = await direct_walk_s(request, start, end, speed)
        if body["walk_only_s"] <= min(max_walk_s, 2 * walk_seconds(TOO_CLOSE_M, speed)):
            return {**body, "options": [], "note": "walk"}

    wishes = Wishes(
        max_walk_s=max_walk_s,
        mode=transit,
        accessible=accessible,
        far=far,
        speed=speed,
        min_transfer_s=ROOMY_TRANSFER_S if roomy_transfers else MIN_TRANSFER_S,
        get_off=get_off,
    )
    local_now = now.astimezone(TZ)
    # Early in the morning, yesterday's late-night trips are still running.
    days = [bus["day"] if bus else local_now.date()]
    if not bus and local_now.hour < LATE_TRIPS_UNTIL:
        days.insert(0, local_now.date() - timedelta(days=1))
    found = [await plan_day(request, day, now, start, end, wishes, bus) for day in days]
    options = [o for f in found for o in f["options"]]
    note = next((f["note"] for f in found if f["note"]), None)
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
        finish(request, o, now)
    return {**body, "mode": mode, "options": options, "note": None if options else note}
