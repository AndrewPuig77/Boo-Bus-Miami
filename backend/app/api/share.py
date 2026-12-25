"""Share my ride: a private link that lets someone follow a rider's bus.

There are no accounts. A link holds a long random id; a second secret, kept on the rider's
phone, is needed to change or stop it. Both travel in request bodies, never in URLs, which
end up in logs.

Shares live only in Redis and delete themselves: soon after the trip should be over, half an
hour after the rider arrives, or at once when they stop. The bus is followed from the feed
the site already has, so the rider's phone can stay locked. The rider's own location is
kept only if they turn it on, and only the latest one.
"""

import asyncio
import hashlib
import json
import secrets
from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import AwareDatetime, BaseModel, Field, field_validator

from app.api.aboard import STOPS, TRIP, find_bus
from app.api.live import current_mode, utcnow
from app.api.reliability import current_service_day, route_names
from app.api.schedule import fetch_all
from app.service_days import VERSION_FOR_DAY

router = APIRouter()

MAX_RIDES = 6
MAX_TRIP = timedelta(hours=8)
# Buses run late, so a link outlives the planned arrival.
KEEP_AFTER_ARRIVAL = timedelta(minutes=90)
KEEP_ARRIVED_S = 1800

Phase = Literal["to_stop", "waiting", "riding", "last_walk", "arrived"]

# Changes a share only if it's still there and the secret is right, in one step: a location
# arriving just after "stop" must not bring the share back.
CHANGE = """
if redis.call('HGET', KEYS[1], 'key') ~= ARGV[1] then return 0 end
if ARGV[2] == 'stop' then redis.call('DEL', KEYS[1]) return 1 end
redis.call('HSET', KEYS[1], 'state', ARGV[3])
if ARGV[4] == '' then redis.call('HDEL', KEYS[1], 'location')
elseif ARGV[4] ~= 'keep' then redis.call('HSET', KEYS[1], 'location', ARGV[4]) end
if ARGV[2] == 'arrived' then redis.call('EXPIRE', KEYS[1], ARGV[5])
else redis.call('EXPIREAT', KEYS[1], redis.call('HGET', KEYS[1], 'until')) end
return 1
"""


class Point(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


class Destination(Point):
    name: str | None = Field(default=None, max_length=120)


class Location(Point):
    accuracy: float = Field(ge=0, le=100_000)
    # How long ago the phone got it: the phone's clock can be wrong.
    age_s: float = Field(default=0, ge=0, le=3600)


class State(BaseModel):
    ride: int = Field(ge=0, lt=MAX_RIDES)
    phase: Phase
    arrive_at: AwareDatetime


class Ride(BaseModel):
    trip_id: str = Field(min_length=1, max_length=64)
    board: int
    alight: int
    board_at: AwareDatetime
    alight_at: AwareDatetime


class NewShare(BaseModel):
    name: str | None = Field(default=None, max_length=30)
    destination: Destination | None = None
    rides: list[Ride] = Field(min_length=1, max_length=MAX_RIDES)
    arrive_at: AwareDatetime
    state: State

    @field_validator("name")
    @classmethod
    def tidy(cls, value: str | None) -> str | None:
        return " ".join(value.split()) or None if value else None


class Viewer(BaseModel):
    id: str = Field(min_length=1, max_length=64)


class Owner(Viewer):
    key: str = Field(min_length=1, max_length=64)


class Change(Owner):
    state: State
    # Whether the rider is sharing their location. Off deletes the last one.
    locating: bool = False
    location: Location | None = None


def share_key(share_id: str) -> str:
    return f"share:{share_id}"


def digest(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


async def ride_info(pool, version: int, ride: Ride) -> dict:
    """What a viewer needs about one ride, from the timetable rather than the phone."""
    info = await fetch_all(pool, TRIP, (version, ride.trip_id))
    stops = {s["sequence"]: s for s in await fetch_all(pool, STOPS, (version, ride.trip_id))}
    if not info or ride.board not in stops or ride.alight not in stops:
        raise HTTPException(404, "unknown trip or stop")
    if ride.board >= ride.alight:
        raise HTTPException(422, "a ride must go forward")
    off = stops[ride.alight]
    return {
        "trip_id": ride.trip_id,
        "route_id": info[0]["route_id"],
        "route_type": info[0]["route_type"],
        "board": ride.board,
        "alight": ride.alight,
        "board_at": ride.board_at.isoformat(),
        "alight_at": ride.alight_at.isoformat(),
        "off": {k: off[k] for k in ("name", "lat", "lon")},
    }


@router.post("/api/shares", status_code=201)
async def create(request: Request, share: NewShare) -> dict:
    now = utcnow()
    if share.arrive_at > now + MAX_TRIP or share.arrive_at <= now - KEEP_AFTER_ARRIVAL:
        raise HTTPException(422, "this trip can't be shared")
    if share.state.ride >= len(share.rides):
        raise HTTPException(422, "no such ride")
    pool = request.app.state.pool
    version = await fetch_all(pool, VERSION_FOR_DAY, {"day": current_service_day(now)})
    if not version:
        raise HTTPException(503, "no timetable")
    rides = [await ride_info(pool, version[0]["id"], r) for r in share.rides]
    names = await route_names(pool, [r["route_id"] for r in rides])
    for r in rides:
        r["route"] = names.get(r["route_id"], {"route_id": r["route_id"]})

    until = share.arrive_at + KEEP_AFTER_ARRIVAL
    share_id, key = secrets.token_urlsafe(16), secrets.token_urlsafe(16)
    trip = {
        "name": share.name,
        "destination": share.destination and share.destination.model_dump(),
        "rides": rides,
        "arrive_at": share.arrive_at.isoformat(),
    }
    async with request.app.state.redis.pipeline(transaction=True) as pipe:
        pipe.hset(
            share_key(share_id),
            mapping={
                "key": digest(key),
                "until": int(until.timestamp()),
                "trip": json.dumps(trip),
                "state": share.state.model_dump_json(),
            },
        )
        pipe.expireat(share_key(share_id), int(until.timestamp()))
        await pipe.execute()
    return {"id": share_id, "key": key, "until": until.isoformat()}


async def change(request: Request, owner: Owner, kind: str, state: str, location: str) -> None:
    done = await request.app.state.redis.eval(
        CHANGE,
        1,
        share_key(owner.id),
        digest(owner.key),
        kind,
        state,
        location,
        KEEP_ARRIVED_S,
    )
    if not done:
        raise HTTPException(404, "not being shared")


@router.post("/api/shares/update", status_code=204)
async def update(request: Request, body: Change) -> None:
    location = ""
    if body.locating and body.state.phase != "arrived":
        location = "keep"
        if spot := body.location:
            at = utcnow() - timedelta(seconds=spot.age_s)
            location = json.dumps(
                {"lat": spot.lat, "lon": spot.lon, "accuracy": spot.accuracy, "at": at.isoformat()}
            )
    kind = "arrived" if body.state.phase == "arrived" else "going"
    await change(request, body, kind, body.state.model_dump_json(), location)


@router.post("/api/shares/stop", status_code=204)
async def stop(request: Request, owner: Owner) -> None:
    await change(request, owner, "stop", "", "")


def eta(bus: dict, sequence: int) -> datetime | None:
    """When the bus should reach a stop still ahead of it, or None if it's past it."""
    stop = next((s for s in bus["ahead"] if s["sequence"] == sequence), None)
    return stop and bus["origin"] + timedelta(seconds=stop["arr"] + bus["late"])


@router.post("/api/shares/view")
async def view(request: Request, viewer: Viewer) -> dict:
    """What someone with the link sees now."""
    saved = await request.app.state.redis.hgetall(share_key(viewer.id))
    if not saved:
        raise HTTPException(404, "this shared ride has ended")
    now = utcnow()
    trip, state = json.loads(saved["trip"]), json.loads(saved["state"])
    rides, phase = trip["rides"], state["phase"]
    at = min(state["ride"], len(rides) - 1)
    going = phase in ("to_stop", "waiting", "riding")

    # This ride's bus and the ones after it: they decide when the rider gets there.
    ahead = range(at, len(rides)) if going else range(0)
    found = await asyncio.gather(*(find_bus(request, rides[i]["trip_id"], now) for i in ahead))
    buses = dict(zip(ahead, found, strict=True))
    arrive = datetime.fromisoformat(state["arrive_at"])
    last = len(rides) - 1
    if buses.get(last) and (due := eta(buses[last], rides[last]["alight"])):
        planned = datetime.fromisoformat(rides[last]["alight_at"])
        arrive = max(now, due) + (datetime.fromisoformat(trip["arrive_at"]) - planned)

    # The bus this one connects to could leave first.
    tight = False
    if going and at < last and buses[at] and (off := eta(buses[at], rides[at]["alight"])):
        leaves = buses[at + 1] and eta(buses[at + 1], rides[at + 1]["board"])
        tight = off > (leaves or datetime.fromisoformat(rides[at + 1]["board_at"]))

    # Where the rider is going is theirs to share. Without it, only the bus is shown: the
    # rest of its way would give the place away.
    open_trip = trip["destination"] is not None
    bus = buses.get(at)
    here = rides[at]

    def way(i: int, ride: dict) -> list[int] | None:
        # Changing buses happens at a public stop, so only the first ride hides where it began.
        if i > at or (at and not bus):
            return [ride["board"], ride["alight"]]
        # From where the bus is, never from where the rider first got on: that could be next
        # to their home.
        return [bus["last"]["sequence"], ride["alight"]] if i == at and bus else None

    spot = json.loads(saved["location"]) if "location" in saved else None
    return {
        "server_time": now.isoformat(),
        "mode": await current_mode(request.app.state.redis),
        "name": trip["name"],
        "phase": phase,
        "ride": at,
        "arrive_at": arrive.isoformat(),
        "tight": tight,
        "destination": trip["destination"],
        "rides": [
            {
                "trip_id": r["trip_id"],
                "route": r["route"],
                "route_type": r["route_type"],
                "path": way(i, r) if open_trip and going else None,
                "off": r["off"] if open_trip and i >= at else None,
            }
            for i, r in enumerate(rides)
        ],
        "bus": bus
        and {
            "lat": bus["lat"],
            "lon": bus["lon"],
            "gps_age_s": bus["gps_age_s"],
            "picked_up": bus["last"]["sequence"] >= here["board"],
            "passed": bus["last"]["sequence"] >= here["alight"],
        },
        "location": spot
        and {
            **{k: spot[k] for k in ("lat", "lon", "accuracy")},
            "age_s": max(0, round((now - datetime.fromisoformat(spot["at"])).total_seconds())),
        },
    }
