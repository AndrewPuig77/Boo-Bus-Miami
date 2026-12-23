"""Turn one trip's GPS pings into stop arrival times and an outcome.

1. Place each stop on the trip's path, in order (metres along the path).
2. Place each ping on the path. Pings may only move forward a plausible distance from
   the last one, so loops and GPS noise can't jump the bus around; positions never go
   backwards.
3. The time the bus reached a stop is interpolated between the last ping before it and
   the first ping past it. The first stop uses departure (when the bus left), the others
   arrival.

A bus often reports a trip before starting it, while it finishes the one before or waits at
the terminal. On a loop that spot is also the end of the path, and since positions never go
backwards the bus would stay there. So the trip is also tried from each time the bus left
the first stop, and the start that matches the timetable at the most stops is kept.
"""

import statistics
from dataclasses import dataclass, field

from app.detection.geometry import Path

# A ping or stop farther than this from the path is off-route (detour, bad GPS, bad data).
MAX_OFFSET_M = 150.0
# How close to a stop counts as "at the stop".
STOP_RADIUS_M = 30.0
# Fastest plausible bus speed, used to limit how far a ping can move along the path.
MAX_SPEED_MS = 35.0
# How close to the first stop a bus has to come to be about to start its trip there.
START_RADIUS_M = 150.0
# No bus runs this early: it's still on the trip before.
TOO_EARLY_S = -1200
# Pings this far apart in time are too sparse to interpolate between.
MAX_INTERPOLATION_GAP_S = 240.0

# A stop is "on time" from 1 minute early to 5 minutes late (the usual US transit
# definition), and a trip counts as completed when at least half its stops were seen.
EARLY_S = -60
LATE_S = 300
COMPLETED_COVERAGE = 0.5


@dataclass(frozen=True)
class StopTime:
    sequence: int
    stop_id: str
    lon: float
    lat: float
    scheduled: float  # unix time


@dataclass(frozen=True)
class Ping:
    ts: float  # unix time
    lon: float
    lat: float


@dataclass(frozen=True)
class Arrival:
    sequence: int
    stop_id: str
    scheduled: float
    observed: float

    @property
    def delay_s(self) -> int:
        return round(self.observed - self.scheduled)


@dataclass
class TripTrack:
    arrivals: list[Arrival] = field(default_factory=list)
    stops_total: int = 0
    pings_used: int = 0
    first_sequence: int | None = None
    last_sequence: int | None = None

    @classmethod
    def for_stops(cls, stops: list[StopTime]) -> "TripTrack":
        return cls(
            stops_total=len(stops),
            first_sequence=stops[0].sequence if stops else None,
            last_sequence=stops[-1].sequence if stops else None,
        )

    @property
    def coverage(self) -> float:
        return len(self.arrivals) / self.stops_total if self.stops_total else 0.0

    @property
    def on_time(self) -> int:
        return sum(EARLY_S <= a.delay_s <= LATE_S for a in self.arrivals)

    def delay_at(self, sequence: int | None) -> int | None:
        return next((a.delay_s for a in self.arrivals if a.sequence == sequence), None)

    @property
    def start_delay_s(self) -> int | None:
        return self.delay_at(self.first_sequence)

    @property
    def end_delay_s(self) -> int | None:
        return self.delay_at(self.last_sequence)

    @property
    def median_delay_s(self) -> int | None:
        return round(statistics.median(a.delay_s for a in self.arrivals)) if self.arrivals else None

    @property
    def max_delay_s(self) -> int | None:
        return max((a.delay_s for a in self.arrivals), default=None)


def locate_stops(path: Path, stops: list[StopTime]) -> list[float | None]:
    """Each stop's distance along the path, in trip order; None if it isn't on the path."""
    positions: list[float | None] = []
    floor = 0.0
    previous: StopTime | None = None
    for stop in stops:
        # Search ahead of the last stop, a few times the straight-line distance to it.
        step = (
            path.straight_distance((previous.lon, previous.lat), (stop.lon, stop.lat))
            if previous
            else path.length
        )
        along, offset = path.locate(stop.lon, stop.lat, floor, floor + max(1500.0, 3 * step))
        if offset > MAX_OFFSET_M:
            positions.append(None)
        else:
            positions.append(along)
            floor = along
        previous = stop
    return positions


def track_pings(
    path: Path, pings: list[Ping], start: float | None = None
) -> list[tuple[float, float]]:
    """(time, distance along the path) for each usable ping, never moving backwards.

    `start` places the first ping, when it's known to be there.
    """
    track: list[tuple[float, float]] = []
    for ping in sorted(pings, key=lambda p: p.ts):
        if start is not None and not track:
            track.append((ping.ts, start))
            continue
        if track:
            last_ts, last_along = track[-1]
            reach = max(1000.0, MAX_SPEED_MS * (ping.ts - last_ts))
            along, offset = path.locate(ping.lon, ping.lat, last_along - 300, last_along + reach)
        else:
            along, offset = path.locate(ping.lon, ping.lat)
        if offset > MAX_OFFSET_M:
            continue
        track.append((ping.ts, max(along, track[-1][1]) if track else along))
    return track


def crossing_time(track: list[tuple[float, float]], target: float) -> float | None:
    """When the track first reached `target` metres, if pings bracket that moment."""
    for i, (ts, along) in enumerate(track):
        if along >= target:
            if i == 0:
                return None  # already past when tracking started
            prev_ts, prev_along = track[i - 1]
            if ts - prev_ts > MAX_INTERPOLATION_GAP_S:
                return None
            if along == prev_along:
                return ts
            return prev_ts + (ts - prev_ts) * (target - prev_along) / (along - prev_along)
    return None


def departures(path: Path, stop: StopTime, along: float, pings: list[Ping]) -> list[int]:
    """Where in `pings` the bus may be leaving a stop: its last ping there, once per visit.

    A bus can wait a little past the stop, so if it was never right at it, its last ping
    nearby counts.
    """
    leaving: list[int] = []
    at_stop = near_before = False
    for i, p in enumerate(pings):
        near = path.straight_distance((p.lon, p.lat), (stop.lon, stop.lat)) <= START_RADIUS_M
        if near:
            here = path.locate(p.lon, p.lat, 0, along + START_RADIUS_M)[0] <= along + STOP_RADIUS_M
            if not near_before:
                leaving.append(i)
                at_stop = here
            elif here or not at_stop:
                leaving[-1] = i
                at_stop = at_stop or here
        near_before = near
    return leaving


def has_started(track: TripTrack) -> bool:
    """Whether the bus is on this trip yet, not just reporting it."""
    return any(a.delay_s > TOO_EARLY_S for a in track.arrivals)


def analyze_trip(path: Path, stops: list[StopTime], pings: list[Ping]) -> TripTrack:
    if not stops or not pings:
        return TripTrack.for_stops(stops)
    pings = sorted(pings, key=lambda p: p.ts)
    places = locate_stops(path, stops)
    tracks = [track_pings(path, pings)]
    if places[0] is not None:
        tracks += [
            track_pings(path, pings[i:], start=places[0])
            for i in departures(path, stops[0], places[0], pings)
        ]
    # The first of equals: the plain reading, unless another explains more of the trip.
    return max(
        (match_stops(path, stops, places, track) for track in tracks),
        key=lambda t: sum(a.delay_s > TOO_EARLY_S for a in t.arrivals),
    )


def match_stops(
    path: Path,
    stops: list[StopTime],
    places: list[float | None],
    track: list[tuple[float, float]],
) -> TripTrack:
    result = TripTrack.for_stops(stops)
    result.pings_used = len(track)
    if len(track) < 2:
        return result

    for index, (stop, along) in enumerate(zip(stops, places, strict=True)):
        if along is None:
            continue
        target = along + STOP_RADIUS_M if index == 0 else along - STOP_RADIUS_M
        target = min(max(target, 0.0), path.length)
        observed = crossing_time(track, target)
        if observed is not None:
            result.arrivals.append(Arrival(stop.sequence, stop.stop_id, stop.scheduled, observed))
    return result


def classify(track: TripTrack, canceled: bool, data_gap: bool) -> str:
    """The trip's outcome. A gap in our own collection never counts for or against the agency.

    During a gap nothing is judged, not even announced cancellations (the trip may have
    been reinstated while we weren't looking). Otherwise every rate would be computed over
    a biased sample: only the cancellations, with the trips that ran missing.
    """
    if track.coverage >= COMPLETED_COVERAGE:
        return "completed"
    if data_gap:
        return "no_data"
    if canceled and not track.arrivals:
        return "canceled"
    if track.arrivals:
        return "partial"
    return "ghost"
