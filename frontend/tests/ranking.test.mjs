// node --experimental-strip-types --test tests/ranking.test.mjs
import { journeyKey, recommendation, tripReasons } from "../src/ranking.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defaults,
  rank,
  timing,
  streetStop,
  reliability,
  connectionChance,
  weights,
} from "../src/ranking.ts";

const at = (m) => new Date(m * 60000).toISOString();
function ride(grade, arrival, late = 0, board = 10) {
  const pct = { A: 100, B: 90, D: 50, F: 15 }[grade];
  const samples = Array(5).fill(grade === "F" ? 600 : 0);
  return {
    type: "bus",
    board: { at: at(board), delays_s: samples },
    alight: { at: at(arrival), delays_s: samples },
    live: { status: "tracking", delay_s: late * 60, gps_age_s: 10 },
    record: grade ? { grade, judged: 100, showed_up_pct: pct, on_time_pct: pct } : null,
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
  assert.deepEqual(sorted([late, missed, early, option([ride("A", 40, -11)])]), [late, early]);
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

test("specified weights and observable inputs determine the score", () => {
  assert.deepEqual(weights, { show: 25, punctual: 20, delay: 20, transfer: 15, gps: 10, slot: 10 });
  const leg = ride("A", 50);
  assert.equal(reliability([leg]).score, 100);
  leg.record.showed_up_pct = 80;
  leg.record.on_time_pct = 75;
  leg.live.gps_age_s = 180;
  leg.live.delay_s = 450;
  leg.board.delays_s = [0, 0, 0, 400, 500];
  const result = reliability([leg]);
  assert.deepEqual(result.factors, {
    show: 80,
    punctual: 75,
    delay: 50,
    transfer: 100,
    gps: 50,
    slot: 60,
  });
  assert.equal(result.score, 71);
});
test("three good legs cannot mask a severely unreliable leg", () => {
  const legs = [ride("A", 20), ride("A", 35, 0, 25), ride("F", 50, 0, 40), ride("A", 65, 0, 55)];
  assert.equal(reliability(legs).factors.show, 100);
  legs[2].live.gps_age_s = 120;
  const result = reliability(legs);
  assert.equal(result.tier, 2);
  assert.equal(result.factors.show, 15);
});
test("empirical connections include transfer walking and live timing", () => {
  const a = ride("A", 20),
    b = ride("A", 40, 0, 24);
  a.alight.delays_s = [0, 0, 0, 90, 150];
  assert.equal(connectionChance(a, b, 0), 80);
  assert.equal(connectionChance(a, b, 60), 60);
  b.live.delay_s = 120;
  assert.equal(connectionChance(a, b, 60), 100);
  b.board.delays_s = [];
  assert.equal(connectionChance(a, b, 0), null);
  assert.ok(reliability([a, b]).missing.has("transfer"));
});
test("offline data cannot claim fresh GPS or live timing", () => {
  const a = ride(null, 20);
  a.live = { status: "unknown" };
  a.board.delays_s = [];
  const r = reliability([a]);
  assert.equal(r.tier, 1);
  assert.equal(r.missing.size, 5);
  assert.equal(r.factors.gps, 50);
});
test("a stale GPS update stops changing the arrival time", () => {
  const a = ride("A", 30, 8);
  a.live.gps_age_s = 301;
  assert.equal(timing(option([a])).arrive, Date.parse(at(30)));
  assert.equal(reliability([a]).factors.gps, 0);
});

test("arrival sorting keeps the dependable trip as the reference", () => {
  const reliable = option([ride("A", 50)]);
  const faster = option([ride("F", 30)]);
  const options = sorted([reliable, faster], { priority: "earliest" });
  assert.equal(options[0], faster);
  assert.equal(recommendation(options, false).option, reliable);
  assert.equal(recommendation([faster], false).tier, 1);
  faster.legs[0].live.gps_age_s = 120;
  assert.equal(recommendation([faster], false).tier, 2);
});

test("filters every ride and transfer, including cached trips with missing access data", () => {
  const bus = { ...ride("A", 20), route_type: 3, wheelchair: true };
  bus.board.wheelchair = bus.alight.wheelchair = true;
  const train = { ...ride("A", 40, 0, 26), route_type: 2, wheelchair: true };
  train.board.wheelchair = train.alight.wheelchair = true;
  const a = option([bus]),
    b = option([train]),
    both = option([bus, train]);
  const all = [a, b, both, option([{ ...train, route_type: 0, wheelchair: null }])];
  assert.deepEqual(sorted(all, { transit: "bus" }), [a]);
  assert.deepEqual(sorted(all, { transit: "metro" }), [b]);
  assert.equal(sorted(all, { accessible: true }).length, 3);
  delete train.board.wheelchair;
  assert.deepEqual(sorted(all, { accessible: true }), [a]);
  bus.wheelchair = false;
  assert.deepEqual(sorted(all, { accessible: true }), []);
});

test("prioritize current tracking and a usable backup over generic route labels", () => {
  const bus = ride("B", 30);
  bus.route_type = 3;
  assert.deepEqual(tripReasons([bus]), ["bus", "direct"]);
  bus.live.gps_age_s = 300;
  assert.deepEqual(tripReasons([bus]), ["gps", "direct"]);
  const early = ride("F", 30, -1);
  early.record.ghost_pct = 45;
  early.next_departure_gap_s = 3600;
  assert.deepEqual(tripReasons([early]), ["longWait", "late"]);
  early.live.gps_age_s = 240;
  assert.deepEqual(tripReasons([early]), ["missed", "longWait"]);
});
test("sparse history and early arrivals never earn a late tag", () => {
  const sparse = ride("F", 30);
  sparse.record.judged = 19;
  sparse.board.delays_s = [600, 600, 600, 600];
  assert.deepEqual(tripReasons([sparse]), ["limited", "tracked"]);
  sparse.board.delays_s = Array(5).fill(-120);
  assert.deepEqual(tripReasons([sparse]), ["early", "limited"]);
});
test("one hour vs ten minute backup can reverse a small arrival advantage", () => {
  const a = ride("B", 30),
    b = ride("B", 32);
  a.live = b.live = { status: "scheduled" };
  a.next_departure_gap_s = 3600;
  b.next_departure_gap_s = 600;
  const fast = option([a]),
    safe = option([b]);
  assert.ok(Math.abs(timing(fast).lossSeconds - 360) < 0.01);
  assert.deepEqual(sorted([fast, safe]), [safe, fast]);
  assert.equal(recommendation([fast, safe], false).option, safe);
  assert.deepEqual(sorted([fast, safe], { priority: "earliest" }), [fast, safe]);
  a.live = { status: "tracking", gps_age_s: 10, delay_s: 60 };
  assert.equal(timing(fast).lossSeconds, 0);
  delete b.next_departure_gap_s;
  assert.equal(timing(safe).lossSeconds, null);
});
test("missed connection costs the wait for the next departure", () => {
  const a = ride("A", 20),
    b = ride("A", 40, 0, 24);
  a.alight.delays_s = [0, 0, 0, 90, 150];
  a.next_departure_gap_s = 600;
  b.next_departure_gap_s = 1800;
  assert.ok(Math.abs(reliability([a, b]).lossSeconds - 360) < 0.01);
  assert.deepEqual(tripReasons([a, b]), ["longWait", "tight"]);
});

test("a possible ghost overrides excellent history even on a transfer and earliest sort", () => {
  const ghost = {
    ...ride("A", 32, 0, 25),
    trip_id: "8",
    live: { status: "not_tracking", possible_no_show: true },
  };
  const safe = option([ride("B", 50)]);
  const raw = {
    server_time: at(0),
    options: [option([ghost]), option([ride("A", 20), ghost]), safe],
  };
  for (const priority of ["earliest", "reliable"]) {
    const plan = rank(raw, { ...defaults, priority });
    assert.deepEqual(plan.options, [safe]);
    assert.deepEqual(plan.possibleNoShows, [ghost]);
  }
  ghost.live = { status: "not_tracking" };
  assert.equal(sorted(raw.options).length, 3);
  ghost.live = { status: "tracking", gps_age_s: 0, delay_s: 0 };
  assert.equal(rank(raw, defaults).possibleNoShows.length, 0);
});

test("stationary bus is removed even with an on-time reading and perfect history", () => {
  const leg = ride("A", 20);
  leg.live.ghost_reason = "stopped";
  const raw = { server_time: at(0), options: [option([leg])] };
  const plan = rank(raw, defaults);
  assert.equal(plan.options.length, 0);
  assert.deepEqual(plan.possibleNoShows, [leg]);
  delete leg.live.ghost_reason;
  assert.equal(rank(raw, defaults).options.length, 1);
});
test("fresh significant delays lose green and current on-time service wins", () => {
  const late = option([ride("A", 20, 6)]),
    current = option([ride("B", 28, 0)]);
  assert.equal(timing(late).tier, 1);
  assert.deepEqual(sorted([late, current]), [current, late]);
  assert.equal(recommendation([late, current], false).option, current);
  assert.deepEqual(sorted([late, current], { priority: "earliest" }), [late, current]);
});

test("live disruption overrides past performance until service resumes", () => {
  const a = ride("A", 30),
    b = ride("B", 45);
  a.trip_id = "first";
  b.trip_id = "next";
  for (const reason of ["late", "stopped", "unconfirmed"]) {
    a.live.ghost_reason = reason;
    const safe = option([b]);
    assert.deepEqual(sorted([option([a]), safe]), [safe]);
  }
  delete a.live.ghost_reason;
  a.record.showed_up_pct = 10;
  assert.equal(reliability([a]).factors.show, 100);
  a.live.status = "scheduled";
  assert.equal(reliability([a]).factors.show, 10);
});

test("refresh preserves a journey across live changes but distinguishes a new boarding", () => {
  const a = option([ride("A", 35)]);
  const b = structuredClone(a);
  b.legs[0].live.delay_s = 120;
  assert.equal(journeyKey(a), journeyKey(b));
  b.legs[0].board.at = at(15);
  assert.notEqual(journeyKey(a), journeyKey(b));
});

test("segment estimates affect arrival, transfer feasibility and visible alerts", () => {
  const a = ride("A", 20),
    b = ride("A", 45, 0, 24);
  a.forecast = { adjustment_s: 180, segments: 4, traffic_s: 150, incident: "crash" };
  assert.equal(timing(option([a])).arrive, Date.parse(at(23)));
  assert.equal(timing(option([a])).leave, Date.parse(at(10)));
  assert.deepEqual(tripReasons([a]), ["crash", "traffic"]);
  assert.deepEqual(sorted([option([a, b])]), []);
});
