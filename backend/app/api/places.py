"""Addresses and places in Miami-Dade, looked up on OpenStreetMap's Nominatim.

Its usage policy allows one lookup a second and no search-as-you-type, so lookups are
spaced out, cached, and only made when someone submits a search.
"""

import asyncio
import time as clock

import httpx
from fastapi import APIRouter, HTTPException, Query, Request

from app.api.cache import cached, remember

router = APIRouter()

# Miami-Dade County, as west,north,east,south.
MIAMI_DADE_VIEWBOX = "-80.88,25.98,-80.11,25.13"
LIMIT = 40
CACHE_S = 30 * 24 * 3600
LOOKUP_GAP_S = 1.1  # Nominatim: at most one request per second
_lookup = {"lock": asyncio.Lock(), "last": 0.0}
# Tests swap in a fake; None means the real network.
transport: httpx.AsyncBaseTransport | None = None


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
    if (found := await cached(redis, key)) is not None:
        return found

    async with _lookup["lock"]:
        wait = _lookup["last"] + LOOKUP_GAP_S - clock.monotonic()
        if wait > 0:
            await asyncio.sleep(wait)
        try:
            async with httpx.AsyncClient(
                transport=transport,
                timeout=8,
                headers={"User-Agent": settings.geocoder_user_agent},
            ) as client:
                resp = await client.get(
                    settings.geocoder_url,
                    params={
                        "q": query,
                        "format": "jsonv2",
                        "limit": LIMIT,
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
    await remember(redis, key, results, CACHE_S)
    return results
