import assert from "node:assert/strict";
import { test } from "node:test";
import {
  arrival,
  finished,
  guideSteps,
  metres,
  markedFill,
  nextRide,
  probablyLeft,
  offLine,
  stopMarks,
  withDelays,
} from "../src/guide.ts";
import { stationName } from "../src/stationName.ts";
import { colorGap, distinctColors, isPale } from "../src/rideColors.ts";

const p = (lat, lon) => ({ lat, lon });
const ride = (color, extra = {}) => ({
  type: "bus",
  route: { route_id: color, color },
  board: { ...p(25.7, -80.2), name: "A" },
  alight: { ...p(25.8, -80.2), name: "B" },
  path: [
    [25.7, -80.2],
    [25.8, -80.2],
  ],
  ...extra,
});
const walk = (to, duration_s = 300) => ({ type: "walk", to, duration_s });
const home = p(25.69, -80.2);
const work = p(25.81, -80.2);

test("a trip becomes walk, get on, ride, walk, in order", () => {
  const trip = {
    legs: [walk({ ...p(25.7, -80.2), stop_id: "1", name: "A" }), ride("FF8040"), walk(null)],
  };
  const steps = guideSteps(trip, home, work);
  assert.deepEqual(
    steps.map((s) => [s.kind, s.part]),
    [
      ["walk", 0],
      ["board", 1],
      ["ride", 1],
      ["walk", 2],
    ],
  );
  assert.equal(steps[0].next, trip.legs[1]);
  assert.equal(steps[3].name, null);
  assert.deepEqual([steps[3].to.lat, steps[3].from.lat], [work.lat, 25.8]);
});

test("no step for getting on a bus already ridden, or for a walk of no length", () => {
  const legs = [ride("FF8040", { on_board: true }), walk({ ...p(25.8, -80.2) }, 0), ride("00AA00")];
  assert.deepEqual(
    guideSteps({ legs }, home, work).map((s) => `${s.kind}${s.part}`),
    ["ride1", "board3", "ride3"],
  );
});

test("location finishes a step only when it's exact enough", () => {
  const [w, b, r] = guideSteps({ legs: [walk({ ...p(25.7, -80.2) }), ride("FF8040")] }, home, work);
  const line = r.ride.path;
  const at = (lat, lon, accuracy = 10) => ({ lat, lon, accuracy });
  assert.equal(finished(w, at(25.7001, -80.2), []), true);
  assert.equal(finished(w, at(25.7001, -80.2, 500), []), false);
  assert.equal(finished(w, at(25.695, -80.2), []), false);
  assert.equal(finished(b, at(25.7001, -80.2), line), false, "waiting at the stop");
  assert.equal(finished(b, at(25.71, -80.2), line), true, "riding");
  assert.equal(finished(b, at(25.71, -80.21), line), false, "walked off elsewhere");
  assert.equal(finished(r, at(25.75, -80.2), line), false);
  assert.equal(finished(r, at(25.8, -80.2), line), true);
});

test("distances", () => {
  assert.ok(Math.abs(metres(p(25.7, -80.2), p(25.8, -80.2)) - 11132) < 2);
  assert.ok(
    offLine(p(25.75, -80.2), [
      [25.7, -80.2],
      [25.8, -80.2],
    ]) < 1,
  );
});

test("two rides of the same color get different ones, others keep theirs", () => {
  const colors = (...c) =>
    distinctColors({ legs: c.map((x) => ride(x)) }).legs.map((l) => l.route.color);
  const [first, second] = colors("FF8040", "FF8040");
  assert.equal(first, "FF8040");
  assert.ok(colorGap(first, second) >= 150);
  assert.deepEqual(colors("FF8040", "00AA00"), ["FF8040", "00AA00"]);
  assert.equal(new Set(colors("FF8040", "FF8040", "FF8040")).size, 3);
});

test("only very light colors count as pale", () => {
  assert.deepEqual(["FFFF80", "FFFFFF", "FF8040", "00AA00"].map(isPale), [
    true,
    true,
    false,
    false,
  ]);
});

test("platform names read as stations", () => {
  assert.equal(stationName("DOUGLAS ROAD STAT. RAIL SOUTHBOUND"), "DOUGLAS ROAD STATION");
  assert.equal(stationName("Dadeland South Stat.Rail Southbound"), "Dadeland South Station");
  assert.equal(stationName("GOVERNMENT CTR.STAT.RAIL SOUTHBOUND"), "GOVERNMENT CTR. STATION");
  assert.equal(stationName("BRICKELL STATION RAIL NORTHBOUND"), "BRICKELL STATION");
  assert.equal(stationName("STATE RD 7 & NW 5 ST"), "STATE RD 7 & NW 5 ST");
});

test("the trip being followed keeps its live delays", () => {
  const live = { status: "scheduled", vehicle_id: null, delay_s: null, gps_age_s: 900 };
  const legs = [
    walk(null),
    ride("FF8040", { trip_id: "t1", live }),
    ride("00AA00", { trip_id: "t2", live }),
  ];
  const seen = (vehicle_id, minute) => ({
    trip_id: "t1",
    vehicle_id,
    gps_ts: `2026-12-25T08:0${minute}:00Z`,
  });
  // Bus 10 was replaced by bus 9, and still has an old delay.
  const now = withDelays({ legs }, [seen("9", 5), seen("10", 1)], { 9: 240, 10: 1800 });
  assert.deepEqual(now.legs[1].live, {
    status: "tracking",
    vehicle_id: "9",
    delay_s: 240,
    gps_age_s: 0,
  });
  assert.deepEqual(now.legs[2], legs[2], "a bus that isn't running yet is left as planned");
});

test("the next bus is watched until it's boarded, and noticed when it's gone", () => {
  const trip = { legs: [walk({ ...p(25.7, -80.2) }), ride("FF8040"), walk(null), ride("00AA00")] };
  const steps = guideSteps(trip, home, work);
  const colors = steps.map((_, i) => nextRide(steps, i)?.route.color);
  // walk, get on, ride, walk, get on, ride
  assert.deepEqual(colors, ["FF8040", "FF8040", "00AA00", "00AA00", "00AA00", undefined]);
  assert.equal(probablyLeft(0, 2 * 60_000), false);
  assert.equal(probablyLeft(0, 4 * 60_000), true);
});

test("the wait follows the bus's own position, not just the clock", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const board = { ...p(25.7, -80.2), sequence: 10 };
  const bus = (lat, seq, age_s = 10) => ({
    ...p(lat, -80.2),
    current_stop_sequence: seq,
    gps_ts: new Date(now - age_s * 1000).toISOString(),
  });
  const soon = now + 60_000;
  assert.equal(arrival(board, undefined, soon, now).kind, "unseen");
  // A position this old says nothing about now.
  assert.equal(arrival(board, bus(25.701, 10, 300), soon, now).kind, "unseen");
  const coming = arrival(board, bus(25.72, 8), soon, now);
  assert.deepEqual([coming.kind, coming.stops], ["coming", 3]);
  assert.equal(arrival(board, bus(25.701, 10), soon, now).kind, "arriving");
  assert.equal(arrival(board, bus(25.71, 12), soon, now).kind, "passed");
  // Still at the stop with its doors open, though it reports the next one.
  assert.equal(arrival(board, bus(25.7001, 11), soon, now).kind, "arriving");
});

test("a bus that is close but not about to pick up isn't arriving", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const board = { ...p(25.7, -80.2), sequence: 10 };
  const near = { ...p(25.701, -80.2), gps_ts: new Date(now).toISOString() };
  // One street over, many stops before this one.
  const early = { ...near, current_stop_sequence: 3 };
  assert.equal(arrival(board, early, now + 60_000, now).kind, "coming");
  // Waiting at its first stop until it's time to leave.
  const waiting = { ...near, current_stop_sequence: 10 };
  assert.equal(arrival(board, waiting, now + 10 * 60_000, now).kind, "coming");
  // Without a stop number, how close it is has to do.
  assert.equal(arrival(board, near, now + 60_000, now).kind, "arriving");
});

test("the bar passes a stop only when the bus has", () => {
  // Three stops marked at 1/4, 1/2 and 3/4, and the rider's at the end.
  assert.deepEqual([stopMarks(50), stopMarks(3), stopMarks(1), stopMarks(undefined)], [3, 2, 0, 0]);
  const inPart = (stops, part, from) => {
    for (const away of [5000, 1200, 300, 0]) {
      const fill = markedFill(3, stops, away, from);
      assert.ok(fill > part / 4 && fill < (part + 1) / 4, `${stops} stops, ${away} m: ${fill}`);
    }
  };
  const far = { stops: 12, away: 4800 };
  inPart(12, 0, far);
  inPart(4, 0, far);
  inPart(3, 1, { stops: 3, away: 1200 });
  inPart(2, 2, { stops: 2, away: 800 });
  inPart(1, 3, { stops: 1, away: 400 });
  // A far bus never slips back as it comes closer.
  const trip = [12, 9, 6, 4].map((stops) => markedFill(3, stops, stops * 400, far));
  assert.deepEqual(
    trip,
    [...trip].sort((a, b) => a - b),
  );
  // It moves with the bus between stops.
  const last = { stops: 2, away: 800 };
  assert.ok(markedFill(3, 2, 600, last) > markedFill(3, 2, 800, last));
});
