"""Real walking distances and paths, along sidewalks and crossings.

Uses an OSRM server with a walking profile over OpenStreetMap data: by default the public
one run by FOSSGIS, which allows light use at no more than one request a second. Requests
are spaced out and cached, and riders' addresses never go with them: only this server
talks to it. When it can't answer in time, callers fall back to a straight-line estimate.
"""

import asyncio
import time as clock

import httpx
from fastapi import APIRouter, HTTPException, Query, Request

from app.api.cache import cached, remember
from app.detection.geometry import metres_between

router = APIRouter()

CACHE_S = 24 * 3600
GAP_S = 1.1  # at most one request per second
TIMEOUT_S = 4
MAX_WAIT_S = 3  # a longer queue than this isn't worth holding up a trip for
MAX_WALK_M = 6000
_turn = {"next": 0.0}
# Tests swap in a fake; None means the real network.
transport: httpx.AsyncBaseTransport | None = None

# Walking, at an easy pace. Distances to and from stops follow real paths when the walking
# server answers; otherwise they are straight lines stretched for street corners.
WALK_SPEED_MS = 1.2
WALK_SPEEDS_MS = {"slow": 0.8, "normal": WALK_SPEED_MS, "fast": 1.5}
WALK_DETOUR = 1.25

Point = tuple[float, float]  # lat, lon


def walk_seconds(metres: float, speed: float = WALK_SPEED_MS) -> int:
    return round(metres * WALK_DETOUR / speed)


def path_seconds(metres: float, speed: float = WALK_SPEED_MS) -> int:
    """Time to walk a distance measured along the path itself."""
    return round(metres / speed)


async def _ask(settings, service: str, points: list[Point], params: dict) -> dict | None:
    """One request to the walking server, or None when it's off, busy or not working."""
    if not settings.walk_router_url:
        return None
    now = clock.monotonic()
    wait = max(0.0, _turn["next"] - now)
    if wait > MAX_WAIT_S:
        return None
    _turn["next"] = now + wait + GAP_S
    if wait:
        await asyncio.sleep(wait)
    coords = ";".join(f"{lon:.5f},{lat:.5f}" for lat, lon in points)
    try:
        async with httpx.AsyncClient(
            transport=transport,
            timeout=TIMEOUT_S,
            headers={"User-Agent": settings.geocoder_user_agent},
        ) as client:
            resp = await client.get(
                f"{settings.walk_router_url}/{service}/v1/foot/{coords}", params=params
            )
            resp.raise_for_status()
            body = resp.json()
    except (httpx.HTTPError, ValueError):
        return None
    return body if isinstance(body, dict) and body.get("code") == "Ok" else None


def _key(kind: str, points: list[Point]) -> str:
    # About 10 metres, so a phone's wandering GPS doesn't ask again and again.
    return f"walk:{kind}:" + ";".join(f"{lat:.4f},{lon:.4f}" for lat, lon in points)


async def distances(request: Request, ends: list[Point], stops: list[Point]) -> list[list]:
    """Metres on foot between each end and each stop; None where it isn't known."""
    unknown = [[None] * len(stops) for _ in ends]
    if not stops:
        return unknown
    redis = request.app.state.redis
    key = _key("table", [*ends, *stops])
    if (found := await cached(redis, key)) is not None:
        return found
    body = await _ask(
        request.app.state.settings,
        "table",
        [*ends, *stops],
        {
            "sources": ";".join(str(i) for i in range(len(ends))),
            "destinations": ";".join(str(len(ends) + i) for i in range(len(stops))),
            "annotations": "distance",
        },
    )
    try:
        # Each point is moved to the nearest path; walking there counts too.
        out = [
            [
                None if metres is None else metres + a["distance"] + b["distance"]
                for metres, b in zip(row, body["destinations"], strict=True)
            ]
            for row, a in zip(body["distances"], body["sources"], strict=True)
        ]
    except (KeyError, TypeError, ValueError):
        return unknown
    if len(out) != len(ends):
        return unknown
    await remember(redis, key, out, CACHE_S)
    return out


@router.get("/api/walk")
async def walk(
    request: Request,
    from_lat: float = Query(ge=-90, le=90),
    from_lon: float = Query(ge=-180, le=180),
    to_lat: float = Query(ge=-90, le=90),
    to_lon: float = Query(ge=-180, le=180),
) -> dict:
    """The way on foot between two points: its length and its path, as [lat, lon] pairs."""
    if metres_between(from_lat, from_lon, to_lat, to_lon) > MAX_WALK_M:
        raise HTTPException(422, "Too far to walk")
    points = [(from_lat, from_lon), (to_lat, to_lon)]
    redis = request.app.state.redis
    key = _key("path", points)
    if (found := await cached(redis, key)) is not None:
        return found
    body = await _ask(
        request.app.state.settings,
        "route",
        points,
        {"overview": "full", "geometries": "geojson"},
    )
    try:
        best = body["routes"][0]
        path = [[lat, lon] for lon, lat in best["geometry"]["coordinates"]]
        snapped = sum(p["distance"] for p in body["waypoints"])
        out = {"distance_m": round(best["distance"] + snapped), "path": path}
    except (KeyError, IndexError, TypeError, ValueError) as err:
        raise HTTPException(503, "Walking directions aren't available right now") from err
    await remember(redis, key, out, CACHE_S)
    return out
