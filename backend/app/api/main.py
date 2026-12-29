"""FastAPI app: live vehicles from Redis, schedule data from Postgres.

Shared clients (Redis, the Postgres pool, the update broadcaster) are created once in
`lifespan` and kept on `app.state`.
"""

import asyncio
import contextlib
from collections.abc import AsyncIterator
from datetime import UTC, datetime

from fastapi import FastAPI
from psycopg_pool import AsyncConnectionPool
from redis.asyncio import Redis

from app.api import aboard, alerts, live, places, plan, reliability, schedule, share, trips, walking
from app.api.forecast import Forecast, repeat
from app.api.limits import Limits
from app.api.road_events import current
from app.config import Settings, get_settings


def create_app(settings: Settings | None = None) -> FastAPI:
    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        cfg = settings or get_settings()
        app.state.settings = cfg
        app.state.redis = Redis.from_url(cfg.redis_url, decode_responses=True)
        app.state.broadcaster = live.Broadcaster(app.state.redis)
        ready = asyncio.Event()
        relay = asyncio.create_task(app.state.broadcaster.run(ready))
        try:
            async with AsyncConnectionPool(
                cfg.psycopg_dsn, min_size=1, max_size=5, open=False
            ) as pool:
                app.state.pool = pool
                # Start serving once the update relay is subscribed (or after 5s regardless).
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(ready.wait(), 5)
                forecast = app.state.forecast = Forecast()
                jobs = [
                    asyncio.create_task(repeat(forecast.history, pool, 21600)),
                    asyncio.create_task(repeat(forecast.traffic, pool, 60)),
                ]
                if cfg.traffic_reports:
                    jobs.append(asyncio.create_task(repeat(forecast.incidents, pool, 180)))
                try:
                    yield
                finally:
                    for job in jobs:
                        job.cancel()
                    await asyncio.gather(*jobs, return_exceptions=True)
        finally:
            relay.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await relay
            await app.state.redis.aclose()

    app = FastAPI(title="Ya Viene Miami API", lifespan=lifespan)
    app.add_middleware(Limits)
    app.include_router(live.router)
    app.include_router(schedule.router)
    app.include_router(reliability.router)
    app.include_router(alerts.router)
    app.include_router(trips.router)
    app.include_router(plan.router)
    app.include_router(places.router)
    app.include_router(aboard.router)
    app.include_router(walking.router)
    app.include_router(share.router)

    @app.get("/api/incidents")
    async def incidents():
        return current(app.state.forecast.events, datetime.now(UTC))

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    return app


app = create_app()
