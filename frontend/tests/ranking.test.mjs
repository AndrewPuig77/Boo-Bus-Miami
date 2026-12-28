// node --experimental-strip-types --test tests/ranking.test.mjs
import {
  journeyKey,
  minutesAway,
  recommendation,
  settle,
  share,
  mainWarning,
  tripReasons,
} from "../src/ranking.ts";
import { ghostsNow } from "../src/ghosts.ts";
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
  // Green and mixed are both reliable, so the one that arrives first leads.
  assert.deepEqual(sorted([red, green, mixed]), [mixed, green, red]);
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
  assert.deepEqual(tripReasons([early]), ["late", "tracked"]);
  early.live.gps_age_s = 240;
  assert.deepEqual(tripReasons([early]), ["missed", "late"]);
});
test("a list shows one warning, and none for thin data or a long gap to the next bus", () => {
  const plain = ride("F", 30);
  plain.record.judged = 19;
  plain.board.delays_s = [];
  plain.next_departure_gap_s = 3600;
  assert.equal(mainWarning([plain]), undefined);
  plain.board.delays_s = Array(5).fill(-120);
  assert.equal(mainWarning([plain]), "early");
  plain.record = { ...plain.record, judged: 30, ghost_pct: 45 };
  plain.live = { status: "scheduled" };
  assert.equal(mainWarning([plain]), "missed");
});
test("one trip with an unknown backup doesn't stop arrival times from counting", () => {
  const gap = (leg, seconds) => ({ ...leg, next_departure_gap_s: seconds });
  const soon = option([gap(ride("B", 60), 900)]);
  // A slightly better score, 40 minutes later.
  const later = option([gap(ride("A", 100, 0, 50), 900)]);
  const unknown = option([gap(ride("B", 140, 0, 12), null)]);
  assert.deepEqual(sorted([soon, later]), [soon, later]);
  assert.deepEqual(sorted([unknown, later, soon]), [soon, later, unknown]);
});
test("an unknown backup counts against that trip, unless it's much quicker", () => {
  const known = option([{ ...ride("B", 60), next_departure_gap_s: 900 }]);
  const unknown = (arrival) => option([{ ...ride("B", arrival), next_departure_gap_s: null }]);
  const [slightly, much] = [unknown(55), unknown(45)];
  assert.deepEqual(sorted([slightly, known]), [known, slightly]);
  assert.deepEqual(sorted([known, much]), [much, known]);
  // With nothing known about any of them, the earliest arrival leads.
  assert.deepEqual(sorted([slightly, much]), [much, slightly]);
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
  assert.deepEqual(tripReasons([a, b]), ["tight", "tracked"]);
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
test("less walking and fewer transfers come first when asked for", () => {
  const near = option([ride("B", 60)], 120),
    far = option([ride("A", 40)], 900);
  const twoRides = option([ride("A", 20), ride("A", 35, 0, 26)], 60);
  assert.deepEqual(sorted([far, twoRides, near], { priority: "walk" }), [twoRides, near, far]);
  assert.equal(sorted([twoRides, far, near], { priority: "transfers" }).at(-1), twoRides);
});
test("fresh results never move the list being read, and lost trips are explained", () => {
  const named = (id, arrival, live = {}) => {
    const leg = ride("A", arrival);
    return option([
      {
        ...leg,
        trip_id: id,
        board: { ...leg.board, stop_id: "A" },
        alight: { ...leg.alight, stop_id: "B" },
        live: { ...leg.live, ...live },
      },
    ]);
  };
  const plan = (options, possibleNoShows = []) => ({ options, possibleNoShows });
  const a = named("a", 30),
    b = named("b", 40),
    late = named("a", 30, { delay_s: 240 });
  // Same order: new delays appear in place, with nothing to announce.
  assert.deepEqual(settle(plan([a, b]), plan([late, b])), {
    plan: plan([late, b]),
    changed: false,
    lost: {},
  });
  // New order: places are held, times are still fresh.
  const moved = settle(plan([a, b]), plan([b, late]));
  assert.equal(moved.changed, true);
  assert.deepEqual(moved.plan.options, [late, b]);
  assert.deepEqual(moved.lost, {});
  // A stopped bus is kept on screen and flagged; it recovers if the bus does.
  const stopped = named("a", 30, { ghost_reason: "stopped", delay_s: null }).legs[0];
  const trouble = settle(plan([a, b]), plan([b], [stopped]));
  assert.deepEqual(trouble.lost, { [journeyKey(a)]: "problem" });
  assert.equal(trouble.plan.options[0].legs[0].live.ghost_reason, "stopped");
  assert.deepEqual(settle(trouble.plan, plan([a, b])).lost, {});
  // A trip that left is marked; when all have left, the new list takes over.
  assert.deepEqual(settle(plan([a, b]), plan([b])).lost, { [journeyKey(a)]: "gone" });
  assert.deepEqual(settle(plan([a]), plan([b])), { plan: plan([b]), changed: false, lost: {} });
});
test("a quicker trip is offered only when it's still worth it after counting the risk", () => {
  const trip = (id, arrival, showed, gap, extra = {}) => {
    const leg = ride("A", arrival);
    return option([
      {
        ...leg,
        trip_id: id,
        live: { status: "unknown" },
        record: { judged: 100, showed_up_pct: showed, on_time_pct: 75 },
        next_departure_gap_s: gap * 60,
        ...extra,
      },
    ]);
  };
  const best = option([{ ...ride("A", 50), trip_id: "best", next_departure_gap_s: 600 }]);
  const pick = (quick, prefs = {}) =>
    rank({ server_time: at(0), options: [quick, best] }, { ...defaults, ...prefs });
  // 18 min sooner, 1 in 5 missed, next in 30 min: about 12 min still saved.
  const worth = trip("quick", 32, 80, 30);
  assert.equal(pick(worth).best, journeyKey(best));
  assert.equal(pick(worth).faster, journeyKey(worth));
  assert.equal(timing(worth).weak.kind, "noShow");
  assert.equal(Math.round(timing(worth).weak.missed), 20);
  // The best trip stays the same however the list is sorted.
  assert.equal(pick(worth, { priority: "earliest" }).best, journeyKey(best));
  // 3 in 10 missed and an hour to the next one cancels the saving.
  assert.equal(pick(trip("quick", 32, 70, 60)).faster, undefined);
  // Unknown backup, a usually unreliable bus, a suspected ghost and night trips are never offered.
  assert.equal(pick(trip("quick", 20, 80, 0)).faster, undefined);
  const red = trip("quick", 12, 15, 5, {
    record: { judged: 100, showed_up_pct: 15, on_time_pct: 15 },
  });
  assert.equal(timing(red).tier, 2);
  assert.equal(pick(red).faster, undefined);
  const ghost = { status: "not_tracking", possible_no_show: true };
  assert.equal(pick(trip("quick", 12, 80, 30, { live: ghost })).faster, undefined);
  assert.equal(pick(worth, { night: true }).faster, undefined);
});
test("the chance of a missed bus is described with the nearest simple fraction", () => {
  assert.deepEqual([20, 30, 33, 50, 10, 5].map(share), [
    [1, 5],
    [3, 10],
    [1, 3],
    [1, 2],
    [1, 10],
    [1, 20],
  ]);
});
test("a new best trip is announced instead of swapped in", () => {
  const a = option([{ ...ride("A", 30), trip_id: "a" }]),
    b = option([{ ...ride("A", 40), trip_id: "b" }]);
  const shown = { options: [a, b], best: journeyKey(a), possibleNoShows: [] };
  const held = settle(shown, { ...shown, best: journeyKey(b) });
  assert.equal(held.changed, true);
  assert.equal(held.plan.best, journeyKey(a));
  assert.deepEqual(held.lost, {});
});
test("a ghost bus is flagged on its trip and route, however reliable the route usually is", () => {
  const bus = (vehicle_id, trip_id, route_id) => ({ vehicle_id, trip_id, route_id });
  const fleet = [bus("1", "a", "8"), bus("2", "b", "8"), bus("3", "c", "12"), bus("4", null, "12")];
  const issues = {
    1: { trip_id: "a", reason: "stopped" },
    3: { trip_id: "earlier trip", reason: "late" },
    9: { trip_id: "gone", reason: "late" },
  };
  const snapshot = { server_time: at(10), issues };
  const now = ghostsNow(fleet, snapshot, Date.parse(at(11)));
  assert.deepEqual([...now.byTrip], [["a", "stopped"]]);
  assert.deepEqual([...now.byRoute], [["8", { ghosts: 1, late: 0, running: 2 }]]);
  // A bus that is only very late is counted apart: it is still coming.
  const late = { ...snapshot, issues: { 2: { trip_id: "b", reason: "late" } } };
  assert.deepEqual(
    [...ghostsNow(fleet, late, Date.parse(at(11))).byRoute],
    [["8", { ghosts: 1, late: 1, running: 2 }]],
  );
  const stopped = { ...snapshot, not_moving: { 2: "b", 3: "earlier trip" } };
  assert.deepEqual([...ghostsNow(fleet, stopped, Date.parse(at(11))).notMoving], ["b"]);
  // Old warnings, or none at all, say nothing about now.
  assert.equal(ghostsNow(fleet, snapshot, Date.parse(at(20))).byTrip.size, 0);
  assert.equal(ghostsNow(fleet, null, 0).byRoute.size, 0);
});

test("a bus that has stopped moving loses its place to a similar trip", () => {
  const moving = option([ride("A", 32)]),
    stopped = option([ride("A", 30)]);
  assert.deepEqual(sorted([moving, stopped]), [stopped, moving]);
  stopped.legs[0].live.not_moving = true;
  assert.equal(timing(stopped).tier, 1);
  assert.deepEqual(sorted([stopped, moving]), [moving, stopped]);
});
test("a bus the rider is on is never something to wait for", () => {
  const now = Date.parse(at(12));
  const aboard = { ...ride("F", 20, 3, 10), on_board: true };
  aboard.alight.stop_id = "x";
  const next = { ...ride("A", 40, 0, 27), next_departure_gap_s: 600 };
  const trip = option([aboard, { type: "walk", duration_s: 60 }, next]);
  // It left its last stop before now, and its route often doesn't come: neither matters.
  const plan = rank({ server_time: at(12), options: [trip] }, defaults, now);
  assert.equal(plan.options.length, 1);
  assert.ok(!tripReasons(trip.legs).includes("missed"));
  assert.notEqual(reliability(trip.legs).lossSeconds, null);
  assert.equal(timing(trip).leave, Date.parse(trip.leave_at));
  // Its lateness still counts for the connection.
  const late = { ...aboard, live: { ...aboard.live, delay_s: 10 * 60 } };
  assert.equal(sorted([option([late, { type: "walk", duration_s: 60 }, next])]).length, 0);
});
test("a trip stays the same one as the rider's bus moves along", () => {
  const aboard = { ...ride("A", 20), on_board: true };
  const later = { ...aboard, board: { ...aboard.board, stop_id: "next", at: at(15) } };
  assert.equal(journeyKey(option([aboard])), journeyKey(option([later])));
});
test("choices about vehicles don't rule out the one already boarded", () => {
  const aboard = { ...ride("A", 20), on_board: true, route_type: 1, wheelchair: false };
  const alight = { ...aboard.alight, wheelchair: true };
  assert.equal(sorted([option([aboard])], { transit: "bus" }).length, 1);
  assert.equal(sorted([option([{ ...aboard, alight }])], { accessible: true }).length, 1);
  assert.equal(sorted([option([aboard])], { accessible: true }).length, 0);
});

test("more time to change buses holds up when the first bus runs late", () => {
  // Seven minutes to change, as planned; each late minute takes one away.
  const change = (late) => [option([ride("A", 20, late), ride("A", 40, 0, 27)])];
  for (const [late, plain, roomy] of [
    [0, 1, 1],
    [2, 1, 1],
    [4, 1, 0],
    [6, 0, 0],
  ]) {
    assert.equal(sorted(change(late)).length, plain);
    assert.equal(sorted(change(late), { roomy: true }).length, roomy);
  }
});

test("walks to nearby stops use the planner's own pace", () => {
  assert.equal(minutesAway(600, "normal"), 10);
  assert.equal(minutesAway(600, "slow"), 16);
  assert.equal(minutesAway(600, "fast"), 8);
  assert.equal(minutesAway(5, "normal"), 1);
});
