"""Run with Python and osmium on a Florida .osm.pbf to regenerate public/places.json."""

import json
import sys
from pathlib import Path

import osmium

source = osmium.FileProcessor(sys.argv[1], osmium.osm.NODE | osmium.osm.WAY)
source.with_locations("sparse_mem_array").with_filter(osmium.filter.KeyFilter("name"))
cities = []
places = []
for item in source:
    t = item.tags
    if item.is_node():
        lat, lon = item.location.lat, item.location.lon
    else:
        if not item.nodes or not item.nodes[0].location.valid():
            continue
        lat, lon = item.nodes[0].lat, item.nodes[0].lon
    if not (25.15 < lat < 25.974 and -80.66 < lon < -80.105):
        continue
    if item.is_node() and t.get("place") in ("town", "city", "suburb", "neighbourhood", "village"):
        cities.append((lat, lon, t["name"]))
    category = next(
        (
            t.get(k)
            for k in (
                "shop",
                "amenity",
                "tourism",
                "leisure",
                "office",
                "railway",
                "aeroway",
                "healthcare",
                "public_transport",
            )
            if t.get(k)
        ),
        None,
    )
    if not category or category in (
        "parking_space",
        "bench",
        "waste_basket",
        "gate",
        "platform",
        "parking_entrance",
        "stop_position",
        "toilets",
    ):
        continue
    if item.is_way():
        pts = [(p.lat, p.lon) for p in item.nodes if p.location.valid()]
        lat, lon = (sum(coords) / len(pts) for coords in zip(*pts, strict=True))
    address = " ".join(filter(None, [t.get("addr:housenumber"), t.get("addr:street")]))
    tags = " ".join(
        filter(
            None,
            [
                category.replace("_", " "),
                t.get("cuisine"),
                t.get("brand") if t.get("brand") != t["name"] else None,
            ],
        )
    )
    places.append((t["name"], address, t.get("addr:city"), round(lat, 6), round(lon, 6), tags))

results = []
seen = set()
for name, address, city, lat, lon, tags in sorted(places, key=lambda p: -len(p[1])):
    key = (name.lower(), round(lat, 3), round(lon, 3))
    if key in seen:
        continue
    seen.add(key)
    if not city and cities:
        area = min(cities, key=lambda c: (lat - c[0]) ** 2 + (lon - c[1]) ** 2)
        city = "~" + area[2]
    results.append([name, address, city or "", lat, lon, tags])
data = {
    "license": "© OpenStreetMap contributors, ODbL 1.0 https://www.openstreetmap.org/copyright",
    "places": results,
}
Path(sys.argv[2]).write_text(
    json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf8"
)
print(len(results), "places")
