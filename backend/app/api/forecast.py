"""GPS travel times between consecutive stops. No rider locations leave this service."""

import asyncio
import logging
import statistics
from collections import defaultdict
from datetime import UTC, datetime, timedelta

from app.api.road_events import nearby, road_events
from app.api.schedule import fetch_all
from app.service_days import TZ, UNUSUAL_DAYS

log = logging.getLogger(__name__)

HISTORY = """
WITH steps AS (
 SELECT trip_id,stop_sequence,stop_id,scheduled_at,observed_at,
        lead(stop_sequence) OVER w AS seq,lead(stop_id) OVER w AS dest,
        lead(scheduled_at) OVER w AS due, lead(observed_at) OVER w AS seen
 FROM stop_arrivals WHERE service_date=%s
 WINDOW w AS (PARTITION BY trip_id,vehicle_id ORDER BY stop_sequence)
)
SELECT trip_id,stop_sequence,stop_id,dest,scheduled_at,
       extract(epoch FROM due-scheduled_at)::int AS scheduled,
       extract(epoch FROM seen-observed_at)::int AS actual
FROM steps WHERE seq=stop_sequence+1 AND dest<>stop_id
 AND seen-observed_at BETWEEN interval '5 seconds' AND interval '20 minutes'
 AND due-scheduled_at BETWEEN interval '1 second' AND interval '20 minutes'
ORDER BY trip_id,stop_sequence
"""

# Match the reported stop to its physical location. Some feeds omit stop sequence.
LIVE = """
WITH visits AS (
 SELECT v.vehicle_id,v.trip_id,st.stop_sequence,v.stop_id,min(v.gps_ts) AS at_stop
 FROM vehicle_positions v
 JOIN feed_versions f ON f.is_active
 JOIN trips t ON t.feed_version_id=f.id AND t.trip_id=v.trip_id
 JOIN routes r ON r.feed_version_id=f.id AND r.route_id=t.route_id AND r.route_type=3
 JOIN stop_times st ON st.feed_version_id=f.id AND st.trip_id=v.trip_id AND st.stop_id=v.stop_id
 AND (v.current_stop_sequence IS NULL OR v.current_stop_sequence=st.stop_sequence)
 JOIN stops s ON s.feed_version_id=f.id AND s.stop_id=v.stop_id
 WHERE v.gps_ts BETWEEN %s AND %s
 AND ST_DWithin(s.geom,ST_SetSRID(ST_MakePoint(v.lon,v.lat),4326)::geography,65)
 GROUP BY v.vehicle_id,v.trip_id,st.stop_sequence,v.stop_id
)
SELECT a.vehicle_id,a.trip_id,a.stop_id,b.stop_id AS dest,b.at_stop,
 extract(epoch FROM b.at_stop-a.at_stop)::int AS actual
FROM visits a JOIN visits b ON a.vehicle_id=b.vehicle_id AND a.trip_id=b.trip_id
 AND b.stop_sequence=a.stop_sequence+1
WHERE b.at_stop-a.at_stop BETWEEN interval '5 seconds' AND interval '15 minutes'
"""


def key(a, b, when, unusual=None):
    """`unusual` has the days that run another day's schedule, such as holidays."""
    local = when.astimezone(TZ)
    day = local.date()
    weekend = (unusual or {}).get(day, day.isoweekday()) >= 6
    return (a, b, weekend, local.hour // 3)


class Model:
    def __init__(self, unusual=None):
        self.stats = {}
        self.unusual = unusual or {}

    def learn(self, rows):
        for row in rows:
            k = key(row["stop_id"], row["dest"], row["scheduled_at"], self.unusual)
            n, total = self.stats.get(k, (0, 0))
            # Limit the effect of a single breakdown.
            self.stats[k] = (n + 1, total + min(row["actual"], 3 * row["scheduled"] + 60))

    def estimate(self, k, scheduled):
        n, total = self.stats.get(k, (0, 0))
        if n < 5:
            return scheduled, False
        # Shrink sparse observations toward the published schedule.
        return (total + 8 * scheduled) / (n + 8), True


def peer_delay(rows, tid, vehicle, baseline, now):
    others = {
        r["vehicle_id"]: r["actual"]
        for r in rows
        if r["trip_id"] != tid
        and r["vehicle_id"] != vehicle
        and now - timedelta(minutes=15) <= r["at_stop"] <= now
    }
    if len(others) < 2:
        return 0
    times = list(others.values())
    limit = max(baseline * 1.35, baseline + 30)
    if sum(t >= limit for t in times) < 2 or statistics.median(times) < limit:
        return 0
    return min(300, statistics.median(times) - baseline)


class Forecast:
    def __init__(self):
        self.model = Model()
        self.peers = {}
        self.events = []

    async def history(self, pool):
        today = datetime.now(TZ).date()
        unusual = await fetch_all(pool, UNUSUAL_DAYS)
        model = Model({r["date"]: r["isodow"] for r in unusual})
        for days in range(21, 0, -1):
            rows = await fetch_all(pool, HISTORY, (today - timedelta(days=days),))
            await asyncio.to_thread(model.learn, rows)
            await asyncio.sleep(0)
        self.model = model

    async def traffic(self, pool):
        now = datetime.now(UTC)
        rows = await fetch_all(pool, LIVE, (now - timedelta(minutes=30), now))
        peers = defaultdict(list)
        for row in sorted(rows, key=lambda r: r["at_stop"]):
            peers[row["stop_id"], row["dest"]].append(row)
        self.peers = peers

    async def incidents(self, pool):
        try:
            self.events = await road_events()
        except Exception:
            self.events = []
            raise

    def apply(self, leg, now):
        points = leg.pop("_segments", [])
        if leg["route_type"] != 3 or not points or leg["live"].get("ghost_reason"):
            return
        extra = slow = known = 0
        for (a, at), (b, due) in zip(points, points[1:], strict=False):
            if not at or not due:
                continue
            seconds = (due - at).total_seconds()
            if not 0 < seconds <= 1200:
                continue
            typical, matched = self.model.estimate(key(a, b, at, self.model.unusual), seconds)
            known += int(matched)
            extra += typical - seconds
            if at <= now + timedelta(minutes=30):
                slow += peer_delay(
                    self.peers.get((a, b), []),
                    leg["trip_id"],
                    leg["live"]["vehicle_id"],
                    typical,
                    now,
                )
        event = (
            nearby(self.events, leg["path"], now)
            if leg["board"]["at"] <= now + timedelta(hours=1)
            else None
        )
        if known or slow or event:
            length = (leg["alight"]["at"] - leg["board"]["at"]).total_seconds()
            leg["forecast"] = {
                "adjustment_s": round(max(-length * 0.25, min(length, extra + slow))),
                "segments": known,
                "traffic_s": round(slow),
                "incident": event,
            }


async def repeat(task, pool, seconds):
    while True:
        try:
            await task(pool)
        except Exception:
            log.exception("Unable to refresh %s", task.__name__)
        await asyncio.sleep(seconds)
