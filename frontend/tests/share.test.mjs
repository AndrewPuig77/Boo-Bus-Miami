import { test } from "node:test";
import assert from "node:assert/strict";
import { busSignal, progressOf, situation } from "../src/share.ts";
import { guideSteps } from "../src/guide.ts";

const stop = (stop_id, lat, sequence) => ({ stop_id, lat, lon: -80.2, sequence, at: "" });
const ride = (trip_id, extra = {}) => ({
  type: "bus",
  trip_id,
  board: stop(trip_id + "1", 25.7, 1),
  alight: stop(trip_id + "2", 25.71, 5),
  path: [],
  ...extra,
});
const walk = (to) => ({ type: "walk", to, duration_s: 120 });
const from = { lat: 25.69, lon: -80.2 },
  to = { lat: 25.73, lon: -80.2 };
const phases = (legs) =>
  guideSteps({ legs }, from, to).map((s) => {
    const { ride, phase } = progressOf(s);
    return `${ride} ${phase}`;
  });

test("each step of the guide says which ride it is about", () => {
  const [a, b] = [ride("a"), ride("b")];
  assert.deepEqual(phases([walk(a.board), a, walk(b.board), b, walk(null)]), [
    "0 to_stop",
    "0 waiting",
    "0 riding",
    "1 to_stop",
    "1 waiting",
    "1 riding",
    "1 last_walk",
  ]);
  // Already on the bus, and it stops at the door.
  assert.deepEqual(phases([ride("a", { on_board: true })]), ["0 riding"]);
});

const arrive = Date.parse("2026-12-07T13:41:00Z");
const view = (phase, bus, more = {}) => ({
  phase,
  mode: "live",
  arrive_at: new Date(arrive).toISOString(),
  bus: bus && { gps_age_s: 5, picked_up: false, passed: false, ...bus },
  ...more,
});
const before = arrive - 600_000;

test("never claims more than the phone or the bus showed", () => {
  assert.equal(situation(view("waiting", {}), before), "waiting");
  assert.equal(situation(view("waiting", { picked_up: true }), before), "maybe_on");
  assert.equal(situation(view("to_stop", { picked_up: true }), before), "maybe_on");
  assert.equal(situation(view("riding", { picked_up: true }), before), "riding");
  assert.equal(situation(view("riding", { picked_up: true, passed: true }), before), "passed");
  assert.equal(situation(view("riding", null), arrive + 60_000), "riding");
  assert.equal(situation(view("riding", null), arrive + 360_000), "overdue");
  assert.equal(situation(view("last_walk", null), arrive + 360_000), "overdue");
  assert.equal(situation(view("arrived", null), arrive + 3_600_000), "arrived");
});

test("an old position is never called live", () => {
  assert.equal(busSignal(view("riding", {}), 0), "live");
  assert.equal(busSignal(view("riding", {}), 200), "lost"); // the page itself stopped updating
  assert.equal(busSignal(view("riding", { gps_age_s: 181 }), 0), "lost");
  assert.equal(busSignal(view("riding", null), 0), "unseen");
  assert.equal(busSignal(view("riding", {}, { mode: "down" }), 0), "no_data");
  assert.equal(busSignal(view("last_walk", {}), 0), "none");
});
