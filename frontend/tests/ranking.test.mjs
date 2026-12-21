// node --experimental-strip-types --test tests/ranking.test.mjs
import { recommendation } from "../src/ranking.ts";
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
