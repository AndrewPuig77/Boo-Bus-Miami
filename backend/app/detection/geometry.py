"""Distances: between two places, and along a route's path (linear referencing).

For paths, coordinates are projected onto a flat local plane (accurate to well under 1% across a
county), so everything here is plain Python arithmetic.
"""

import bisect
import math
from collections.abc import Sequence

M_PER_DEG_LAT = 110_574.0
M_PER_DEG_LON_EQUATOR = 111_320.0

# Among candidate positions this much farther from the point than the closest one, the
# earliest along the path wins. Paths that loop back past the same corner otherwise match
# the wrong pass.
TIE_M = 20.0


def metres_between(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Straight-line distance between two places anywhere on the globe."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(a))


class Path:
    """A polyline in metres, with each vertex's distance from the start."""

    def __init__(self, coords: Sequence[tuple[float, float]]) -> None:
        if len(coords) < 2:
            raise ValueError("a path needs at least two points")
        lat0 = sum(lat for _, lat in coords) / len(coords)
        self.lon0 = coords[0][0]
        self.lat0 = coords[0][1]
        self.kx = M_PER_DEG_LON_EQUATOR * math.cos(math.radians(lat0))
        self.coords = list(coords)
        self.points = [self.project(lon, lat) for lon, lat in coords]
        self.cumulative = [0.0]
        for (x1, y1), (x2, y2) in zip(self.points, self.points[1:], strict=False):
            self.cumulative.append(self.cumulative[-1] + math.hypot(x2 - x1, y2 - y1))

    @property
    def length(self) -> float:
        return self.cumulative[-1]

    def project(self, lon: float, lat: float) -> tuple[float, float]:
        return ((lon - self.lon0) * self.kx, (lat - self.lat0) * M_PER_DEG_LAT)

    def locate(
        self, lon: float, lat: float, lo: float = 0.0, hi: float = math.inf
    ) -> tuple[float, float]:
        """The point's position along the path within [lo, hi].

        Returns (metres along the path, metres between the point and the path).
        """
        lo = max(0.0, lo)
        hi = min(self.length, hi)
        if hi < lo:
            lo = hi
        px, py = self.project(lon, lat)
        first = max(0, bisect.bisect_right(self.cumulative, lo) - 1)
        last = min(len(self.points) - 2, bisect.bisect_left(self.cumulative, hi))

        candidates: list[tuple[float, float]] = []
        for i in range(first, last + 1):
            (x1, y1), (x2, y2) = self.points[i], self.points[i + 1]
            seg_start, seg_len = self.cumulative[i], self.cumulative[i + 1] - self.cumulative[i]
            if seg_len == 0:
                t = 0.0
            else:
                t = ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / (seg_len * seg_len)
            # Clamp to the part of this segment inside the window.
            along = min(max(seg_start + max(0.0, min(1.0, t)) * seg_len, lo), hi)
            frac = 0.0 if seg_len == 0 else (along - seg_start) / seg_len
            x, y = x1 + frac * (x2 - x1), y1 + frac * (y2 - y1)
            candidates.append((along, math.hypot(px - x, py - y)))

        best = min(offset for _, offset in candidates)
        return min(c for c in candidates if c[1] <= best + TIE_M)

    def between(self, start: float, end: float) -> list[tuple[float, float]]:
        """The (lon, lat) points from one position along the path to a later one."""

        def at(along: float) -> tuple[float, float]:
            i = min(max(bisect.bisect_right(self.cumulative, along), 1), len(self.coords) - 1)
            step = self.cumulative[i] - self.cumulative[i - 1]
            share = (along - self.cumulative[i - 1]) / step if step else 0.0
            (x1, y1), (x2, y2) = self.coords[i - 1], self.coords[i]
            return x1 + share * (x2 - x1), y1 + share * (y2 - y1)

        inside = zip(self.coords, self.cumulative, strict=True)
        return [at(start), *(c for c, along in inside if start < along < end), at(end)]

    def straight_distance(self, a: tuple[float, float], b: tuple[float, float]) -> float:
        """Metres between two (lon, lat) points."""
        (x1, y1), (x2, y2) = self.project(*a), self.project(*b)
        return math.hypot(x2 - x1, y2 - y1)
