// node --experimental-strip-types --test tests/ranking.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { defaults, rank, timing, streetStop } from "../src/ranking.ts";

const at = (m) => new Date(m * 60000).toISOString();
function ride(grade, arrival, late = 0, board = 10) {
  return {
    type: "bus",
    board: { at: at(board) },
    alight: { at: at(arrival) },
    live: { status: "tracking", delay_s: late * 60 },
    record: { grade },
  };
}
function option(legs, walk = 0) {
  return { legs, walk_s: walk, leave_at: at(10), arrive_at: legs.at(-1).alight.at };
}
const sorted = (options, p = {}) =>
  rank({ server_time: at(0), options }, { ...defaults, ...p }).options;

test("keeps fast red trips and separates mixed journeys", () => {
  const green = option([ride("B", 55)]),
    red = option([ride("F", 30)]);
  const mixed = option([ride("A", 20), ride("D", 45, 0, 26)]);
  assert.deepEqual(sorted([red, mixed, green]), [green, mixed, red]);
  assert.deepEqual(sorted([green, mixed, red], { priority: "earliest" }), [red, mixed, green]);
  assert.equal(timing(option([ride(null, 30)])).tier, 1);
});
test("early and late arrivals and missed transfers", () => {
  const early = option([ride("A", 35, -2)]),
    late = option([ride("A", 32, 4)]);
  const missed = option([ride("B", 20, 5), { type: "walk", duration_s: 60 }, ride("A", 40, 0, 27)]);
  assert.deepEqual(sorted([late, missed, early, option([ride("A", 40, -11)])]), [early, late]);
});
test("apply the total walk cap and night preference", () => {
  const short = option([ride("A", 42)], 60),
    long = option([ride("A", 40)], 301);
  assert.deepEqual(sorted([long, short], { walk: 5 }), [short]);
  assert.deepEqual(sorted([long, short], { walk: 0 }), []);
  assert.deepEqual(sorted([long, short], { night: true }), [short, long]);
  assert.equal(streetStop("Biscayne Blvd & NE 1 St"), true);
  assert.equal(streetStop("SW 8 Street"), false);
});
