"""Small JSON values kept in Redis for a while. A Redis outage only means asking again."""

import json

from redis.exceptions import RedisError


async def cached(redis, key: str):
    try:
        found = await redis.get(key)
    except RedisError:
        return None
    return json.loads(found) if found else None


async def remember(redis, key: str, value, seconds: int) -> None:
    try:
        await redis.set(key, json.dumps(value), ex=seconds)
    except RedisError:
        pass
