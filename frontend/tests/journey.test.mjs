import { test } from "node:test";
import assert from "node:assert/strict";
import { around, placeTags, stopsLeft } from "../src/journey.ts";
import { routeDirections } from "../src/routeDirections.ts";

const stops = ["a", "b", "c", "d"].map((stop_id, i) => ({ stop_id, sequence: i + 5 }));
test("counts the stops until getting off, from where the bus is now", () => {
  const off = { stop_id: "c", sequence: 7 };
  assert.equal(stopsLeft(stops, off, "a"), 3);
  assert.equal(stopsLeft(stops, off, "c"), 1); // the next stop is the one
  assert.equal(stopsLeft(stops, off, null), 3); // not reported: from the plan
  assert.equal(stopsLeft(stops, off, "d"), 3); // no sense counting backwards
  assert.equal(stopsLeft(stops, { stop_id: "z", sequence: 99 }, "a"), null);
});
test("tags never cover each other or leave the screen", () => {
  const view = { x: 0, y: 0, width: 390, height: 600 };
  const tags = [200, 210, 225].map((x, i) => ({ at: { x, y: 300 }, text: `Get off here ${i}` }));
  const spots = placeTags(
    tags,
    tags.map((t) => around(t.at, 20)),
    view,
  );
  const placed = spots.filter(Boolean);
  assert.ok(placed.length >= 2);
  for (const a of placed) {
    assert.ok(a.x >= 0 && a.x + a.width <= 390);
    for (const b of placed)
      if (a !== b)
        assert.ok(
          a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + 28 <= b.y || b.y + 28 <= a.y,
        );
  }
  assert.deepEqual(placeTags([{ at: { x: 900, y: 900 }, text: "far" }], [], view), [null]);
});
test("a route's directions are named, or described by which way they go", () => {
  const shape = (direction_id, headsign, trips, coordinates) => ({
    geometry: { type: "LineString", coordinates },
    properties: { shape_id: headsign + trips, direction_id, headsign, trips },
  });
  const up = [
      [-80, 25],
      [-80, 26],
    ],
    down = [
      [-80, 26],
      [-80, 25],
    ];
  const made = (...features) => ({ type: "FeatureCollection", features });
  const named = made(shape(0, "RARE", 1, up), shape(0, "MALL", 9, up), shape(1, "BEACH", 9, down));
  assert.deepEqual(
    routeDirections(named, false).map((d) => [d.id, d.headsign, d.way]),
    [
      [0, "MALL", "north"],
      [1, "BEACH", "south"],
    ],
  );
  assert.deepEqual(routeDirections(named, false)[0].line, [
    [25, -80],
    [26, -80],
  ]);
  assert.equal(routeDirections(named, true)[0].headsign, null); // rail headsigns are notes
  const same = made(shape(0, "Trolley", 9, up), shape(1, "TROLLEY", 9, down));
  assert.equal(routeDirections(same, false)[0].headsign, null);
  assert.equal(routeDirections(made(shape(0, "Loop", 1, [...up, ...down])), false)[0].way, null);
});
