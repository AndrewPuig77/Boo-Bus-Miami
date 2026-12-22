import { test } from "node:test";
import assert from "node:assert/strict";
import { arrowsAlong, changeArrow, lineFrom } from "../src/arrows.ts";

const at = (x, y) => ({ x, y });
test("arrows follow the line in the direction of travel", () => {
  const corner = [at(0, 0), at(100, 0), at(100, 100)];
  assert.deepEqual(arrowsAlong(corner, 100), [
    { x: 50, y: 0, angle: 0 },
    { x: 100, y: 50, angle: 90 },
  ]);
  assert.deepEqual(
    arrowsAlong([...corner].reverse(), 100).map((a) => a.angle),
    [-90, 180],
  );
  assert.equal(arrowsAlong([at(0, 0), at(30, 0)], 100).length, 1);
  assert.deepEqual(arrowsAlong([at(0, 0), at(5, 0)], 100), []);
  assert.deepEqual(arrowsAlong([at(1, 1), at(1, 1)], 100), []);
  assert.deepEqual(arrowsAlong([], 100), []);
});
test("changing rides always shows an arrow unless it's the same stop", () => {
  assert.deepEqual(changeArrow([at(0, 0), at(100, 0)]), { x: 50, y: 0, angle: 0 });
  for (const end of [at(16, 0), at(-16, 0)]) {
    const beside = changeArrow([at(0, 0), end]);
    assert.equal(Math.round(beside.y), -20);
    assert.equal(Math.abs(beside.angle), end.x > 0 ? 0 : 180);
  }
  assert.equal(changeArrow([at(5, 5), at(5, 5)]), null);
});
test("a bus joins its route where it is, not at the stop behind it", () => {
  const line = [
    [0, 0],
    [0, 10],
    [10, 10],
  ];
  assert.deepEqual(lineFrom(line, [1, 4]), [
    [1, 4],
    [0, 4],
    [0, 10],
    [10, 10],
  ]);
});
