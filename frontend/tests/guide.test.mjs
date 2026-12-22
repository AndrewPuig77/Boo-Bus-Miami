import assert from "node:assert/strict";
import { test } from "node:test";
import { finished, guideSteps, metres, offLine } from "../src/guide.ts";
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
  assert.equal(stationName("BRICKELL STATION RAIL NORTHBOUND"), "BRICKELL STATION");
  assert.equal(stationName("STATE RD 7 & NW 5 ST"), "STATE RD 7 & NW 5 ST");
});
