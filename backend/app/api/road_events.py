"""Public Florida Highway Patrol crash and road condition report."""

import math
import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from html.parser import HTMLParser

import httpx

from app.service_days import TZ

SOURCE = "https://trafficincidents.flhsmv.gov/SmartWebClient/CadView.aspx"


@dataclass(frozen=True)
class Incident:
    lat: float
    lon: float
    reported_at: datetime
    kind: str
    road: str
    detail: str
    blocked: bool


def current(events, now):
    return [e for e in events if timedelta(0) <= now - e.reported_at <= timedelta(hours=2)]


class Report(HTMLParser):
    def __init__(self):
        super().__init__()
        self.cells = []
        self.cell = None
        self.events = []

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.cells = []
        if tag == "td":
            self.cell = ""

    def handle_data(self, data):
        if self.cell is not None:
            self.cell += data

    def handle_endtag(self, tag):
        if tag == "td" and self.cell is not None:
            self.cells.append(self.cell.strip())
            self.cell = None
        if tag != "tr" or len(self.cells) != 9 or self.cells[4].upper() != "MIAMI-DADE":
            return
        try:
            lat, lon = map(float, self.cells[-2:])
            when = datetime.strptime(self.cells[1], "%m/%d/%Y %H:%M:%S").replace(tzinfo=TZ)
        except ValueError:
            return
        if not (25 < lat < 26.2 and -81 < lon < -80):
            return
        detail = " ".join(self.cells[6].upper().split())
        if re.search(
            r"\b(CLEARED|ROADWAY CLEAR|ROAD CLEAR|ALL LANES OPEN|ROAD REOPENED)\b", detail
        ):
            return
        uncertain = re.search(r"\b(UNK|UNKNOWN|POSSIBLE|UNCONFIRMED|NONE|NO|NEGATIVE)\b", detail)
        blocked = bool(
            not uncertain
            and re.search(r"\b(ROAD ?BLOCK(?:AGE)?|BLOCKED|CLOSED|CLOSURE|BLOCKING)\b", detail)
        )
        kind = self.cells[0].lower()
        if "crash" in kind:
            label = "crash"
        elif blocked:
            label = "blockage"
        elif "congestion" in kind or "traffic delay" in kind:
            label = "congestion"
        else:
            return
        self.events.append(
            Incident(lat, lon, when, label, self.cells[5][:200], detail[:180], blocked)
        )


async def road_events():
    async with httpx.AsyncClient(timeout=8) as client:
        response = await client.get(SOURCE)
        response.raise_for_status()
    report = Report()
    report.feed(response.text)
    return report.events


def nearby(events, path, now):
    # A nearby event is context, not proof of causation. Avoid matching across long gaps.
    for event in current(events, now):
        lat, lon, label = event.lat, event.lon, event.kind
        if any(math.hypot((lon - b) * 100000, (lat - a) * 111000) <= 125 for a, b in path):
            return label
        for (a, b), (c, d) in zip(path, path[1:], strict=False):
            x, y = (lon - b) * 100000, (lat - a) * 111000
            dx, dy = (d - b) * 100000, (c - a) * 111000
            length = dx * dx + dy * dy
            if length > 1200**2:
                continue
            t = max(0, min(1, (x * dx + y * dy) / (length or 1)))
            if math.hypot(x - t * dx, y - t * dy) <= 125:
                return label
    return None
