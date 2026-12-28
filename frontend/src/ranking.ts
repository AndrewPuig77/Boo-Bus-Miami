import type { Plan, PlanOption, RideLeg } from "./api";

export type Priority = "reliable" | "earliest" | "walk" | "transfers";
/** How fast the rider walks. */
export type Pace = "slow" | "normal" | "fast";
/** Metres per second, the same as the server plans with. */
export const WALK_MS: Record<Pace, number> = { slow: 0.8, normal: 1.2, fast: 1.5 };
/** Real walks are about this much longer than a straight line, as the server plans too. */
const WALK_DETOUR = 1.25;
/** Minutes on foot to somewhere this many metres away in a straight line. */
export const minutesAway = (metres: number, pace: Pace) =>
  Math.max(1, Math.round((metres * WALK_DETOUR) / WALK_MS[pace] / 60));
export type Preferences = {
  transit: "all" | "bus" | "metro";
  accessible: boolean;
  walk: number;
  /** Look at stops beyond a short walk, for this trip only. */
  far?: boolean;
  pace: Pace;
  /** Skip connections with little time to change. */
  roomy: boolean;
  night: boolean;
  priority: Priority;
};
/** The longest total walk the planner offers. */
export const MAX_WALK_MIN = 60;
export const defaults: Preferences = {
  transit: "all",
  accessible: false,
  walk: 35,
  pace: "normal",
  roomy: false,
  night: false,
  priority: "reliable",
};

export function liveDelay(leg: RideLeg) {
  if (leg.live.ghost_reason) return null;
  if (leg.live.status !== "tracking" || (leg.live.gps_age_s ?? 0) >= 300) return null;
  return leg.live.delay_s;
}

export function delay(leg: RideLeg) {
  return liveDelay(leg) ?? 0;
}

export function arrivalDelay(leg: RideLeg) {
  return delay(leg) + (leg.forecast?.adjustment_s ?? 0);
}

export const weights = { show: 25, punctual: 20, delay: 20, transfer: 15, gps: 10, slot: 10 };
type Factor = keyof typeof weights;
const clip = (value: number) => Math.max(0, Math.min(100, value));

function rideFactors(r: RideLeg) {
  const record = r.record && r.record.judged >= 20 ? r.record : null;
  const observed = r.board.delays_s ?? [];
  const age = r.live.gps_age_s;
  const late = liveDelay(r);
  return {
    show: record?.showed_up_pct ?? null,
    punctual: record?.on_time_pct ?? null,
    // Early departures can be just as costly as late ones.
    delay: late == null ? null : clip(100 - Math.abs(late) / 9),
    gps:
      r.live.status === "not_tracking"
        ? 0
        : r.live.status !== "tracking" || age == null
          ? null
          : clip(((300 - age) * 100) / 240),
    slot:
      observed.length < 5
        ? null
        : (100 * observed.filter((d) => d >= -60 && d <= 300).length) / observed.length,
  };
}

// Sorted historical stop delays. Shift the median to a current vehicle observation
// when present, retaining the observed spread instead of adding the delay twice.
function distribution(ride: RideLeg, end: "board" | "alight") {
  const samples = ride[end].delays_s;
  if (!samples || samples.length < 5) return null;
  const estimated = end === "alight" && !!(ride.forecast?.segments || ride.forecast?.traffic_s);
  if (liveDelay(ride) == null && !estimated) return samples;
  const shift =
    (estimated ? arrivalDelay(ride) : delay(ride)) - samples[Math.floor(samples.length / 2)];
  return samples.map((x) => x + shift);
}

export function connectionChance(a: RideLeg, b: RideLeg, walk: number) {
  const slack = (Date.parse(b.board.at) - Date.parse(a.alight.at)) / 1000 - walk - 120;
  const incoming = distribution(a, "alight"),
    outgoing = distribution(b, "board");
  if (!incoming || !outgoing) return null;
  // Count feasible pairs of arrival and departure observations in linear time.
  let missed = 0,
    made = 0;
  for (const arrival of incoming) {
    while (missed < outgoing.length && outgoing[missed] + slack < arrival) missed++;
    made += outgoing.length - missed;
  }
  return (100 * made) / (incoming.length * outgoing.length);
}

function tracked(ride: RideLeg) {
  if (ride.on_board) return true;
  return (
    !ride.live.ghost_reason &&
    !ride.live.not_moving &&
    ride.live.status === "tracking" &&
    ride.live.gps_age_s != null &&
    ride.live.gps_age_s <= 90
  );
}

export function reliability(legs: PlanOption["legs"]) {
  const rides = legs.filter((l): l is RideLeg => l.type === "bus");
  const rows = rides.map(rideFactors);
  const missing = new Set<Factor>();
  function value(k: Factor, v: number | null) {
    if (v != null) return clip(v);
    missing.add(k);
    return 50;
  }
  function weakest(k: keyof ReturnType<typeof rideFactors>) {
    return rows.length ? Math.min(...rows.map((r) => value(k, r[k]))) : value(k, null);
  }
  // Expected wait at the first failed boarding. Don't charge a tracked vehicle
  // for historical no-shows, or count the same missed connection twice.
  let wait: number | null = 0,
    reached = 1;
  // The boarding most likely to cost time, to explain what could go wrong.
  let weak: { ride: RideLeg; kind: "noShow" | "connection"; missed: number; gap: number } | null =
    null;
  let cost = 0;
  let transfer = 100,
    walk = 0,
    previous: RideLeg | undefined;
  for (const leg of legs) {
    if (leg.type === "walk") {
      walk += leg.duration_s;
      continue;
    }
    const chance = previous ? connectionChance(previous, leg, walk) : 100;
    if (previous) transfer *= value("transfer", chance) / 100;
    if (leg.on_board) {
      previous = leg;
      continue;
    }
    const show = tracked(leg) ? 100 : rideFactors(leg).show;
    const gap = leg.next_departure_gap_s;
    if (chance == null || show == null || gap == null || gap <= 0) wait = null;
    else if (wait !== null) {
      const success = (chance * show) / 10000;
      if ((1 - success) * gap > cost) {
        cost = (1 - success) * gap;
        weak =
          show <= chance
            ? { ride: leg, kind: "noShow", missed: 100 - show, gap }
            : { ride: leg, kind: "connection", missed: 100 - chance, gap };
      }
      wait += reached * (1 - success) * gap;
      reached *= success;
    }
    previous = leg;
    walk = 0;
  }
  const factors = {
    show: rides.length
      ? Math.min(...rides.map((r, i) => (tracked(r) ? 100 : value("show", rows[i].show))))
      : value("show", null),
    punctual: weakest("punctual"),
    delay: weakest("delay"),
    transfer,
    gps: weakest("gps"),
    slot: weakest("slot"),
  };
  const score = Math.round(
    (Object.keys(weights) as Factor[]).reduce((sum, k) => sum + weights[k] * factors[k], 0) / 100,
  );
  const uncertain = missing.has("show") || missing.has("punctual") || missing.has("transfer");
  const liveProblem = rides.some(
    (r) =>
      r.live.not_moving || (tracked(r) && ((liveDelay(r) ?? 0) > 300 || (liveDelay(r) ?? 0) < -60)),
  );
  const onTime =
    rides.length > 0 && !liveProblem && rides.every((r) => tracked(r) && liveDelay(r) != null);
  const tier =
    score >= 80 && !uncertain && !liveProblem
      ? 0
      : score < 60 && (!missing.has("show") || !missing.has("punctual"))
        ? 2
        : 1;
  // Only add historical lateness when the arrival clock lacks a live adjustment.
  const samples = previous?.alight.delays_s;
  if (
    wait !== null &&
    previous &&
    !previous.forecast?.traffic_s &&
    !previous.forecast?.segments &&
    liveDelay(previous) == null &&
    samples &&
    samples.length >= 5
  )
    wait += (reached * samples.reduce((total, s) => total + Math.max(0, s), 0)) / samples.length;
  return { score, tier, factors, missing, lossSeconds: wait, weak, liveProblem, onTime };
}

// Use observed values only. The neutral defaults used for scoring aren't evidence.
function allReasons(legs: PlanOption["legs"]) {
  const rides = legs.filter((leg): leg is RideLeg => leg.type === "bus");
  const { factors, missing } = reliability(legs);
  const rows = rides.map(rideFactors);
  const tags: (
    | "crash"
    | "blockage"
    | "congestion"
    | "traffic"
    | "missed"
    | "transferRisk"
    | "late"
    | "early"
    | "limited"
    | "unknownTransfer"
    | "gps"
    | "bus"
    | "train"
    | "tracked"
    | "direct"
    | "easyTransfer"
    | "soon"
    | "tight"
    | "irregular"
  )[] = [];
  const incident = rides.find((r) => r.forecast?.incident)?.forecast?.incident;
  if (incident) tags.push(incident);
  if (rides.some((r) => (r.forecast?.traffic_s ?? 0) >= 30)) tags.push("traffic");
  const gaps = rides.filter((r) => !r.on_board).map((r) => r.next_departure_gap_s);
  const first = rides[0];
  if (
    rides.some(
      (r) =>
        r.live.status === "not_tracking" ||
        (r.live.status === "tracking" && (r.live.gps_age_s ?? 300) >= 300),
    )
  )
    tags.push("gps");
  if (rides.length > 1 && !missing.has("transfer") && factors.transfer < 60)
    tags.push("transferRisk");
  if (
    rides.some(
      (r) => !tracked(r) && r.record && r.record.judged >= 20 && (r.record.ghost_pct ?? 0) >= 10,
    )
  )
    tags.push("missed");
  if (
    rides.length > 1 &&
    !missing.has("transfer") &&
    factors.transfer >= 60 &&
    factors.transfer < 85
  )
    tags.push("tight");
  const pattern = (test: (s: number) => boolean) =>
    rides.some((r) => {
      if (r.on_board) return false;
      const samples = r.board.delays_s ?? [];
      return samples.length >= 5 && samples.filter(test).length > samples.length / 2;
    });
  if (pattern((s) => s < -60)) tags.push("early");
  else if (pattern((s) => s > 300)) tags.push("late");
  else if (rows.some((r, i) => !tracked(rides[i]) && r.punctual !== null && r.punctual < 75))
    tags.push("irregular");
  if (missing.has("transfer")) tags.push("unknownTransfer");
  if (missing.has("show") || missing.has("punctual")) tags.push("limited");
  if (first && tracked(first))
    tags.push(first.route_type === 3 ? "bus" : first.route_type == null ? "tracked" : "train");
  if (rides.length === 1) tags.push("direct");
  else if (!missing.has("transfer") && factors.transfer >= 90) tags.push("easyTransfer");
  if (gaps.length && gaps.every((g) => g != null && g > 0 && g <= 600)) tags.push("soon");
  return tags;
}

/** The two things most worth knowing about a trip, good or bad. */
export const tripReasons = (legs: PlanOption["legs"]) => allReasons(legs).slice(0, 2);

// What a rider can act on, the most serious first.
const WARNINGS = ["crash", "blockage", "missed", "transferRisk", "early", "late", "tight"] as const;

/** The one warning a trip gets in a list. More would only teach riders to skip them. */
export function mainWarning(legs: PlanOption["legs"]) {
  const reasons = allReasons(legs);
  return WARNINGS.find((warning) => reasons.includes(warning));
}

export function risk(leg: RideLeg) {
  return reliability([leg]).tier;
}

export function timing(option: PlanOption) {
  const rides = option.legs.filter((leg): leg is RideLeg => leg.type === "bus");
  const first = rides[0],
    last = rides.at(-1);
  const { tier, score, lossSeconds, weak, liveProblem, onTime } = reliability(option.legs);
  return {
    tier,
    score,
    lossSeconds,
    weak,
    liveProblem,
    onTime,
    leave: Date.parse(option.leave_at) + (first && !first.on_board ? delay(first) * 1000 : 0),
    arrive: Date.parse(option.arrive_at) + (last ? arrivalDelay(last) * 1000 : 0),
    live: rides.some((r) => liveDelay(r) != null),
  };
}

// Two minutes to change, as the API plans. Someone who asked for more time gets connections
// planned with seven; live delays may use up two of those before the change counts as rushed.
const CHANGE_S = 120;
const ROOMY_CHANGE_S = 300;

// Walk to the first stop, and leave time for each change.
function reachable(option: PlanOption, now: number, change: number) {
  let ready = now;
  for (const leg of option.legs) {
    if (leg.type === "walk") ready += leg.duration_s * 1000;
    else {
      if (!leg.on_board && Date.parse(leg.board.at) + delay(leg) * 1000 < ready) return false;
      ready = Date.parse(leg.alight.at) + (arrivalDelay(leg) + change) * 1000;
    }
  }
  return true;
}

type Candidate = ReturnType<typeof timing> & { option: PlanOption };
function byReliability(options: Candidate[], night: boolean) {
  // Compare like with like. If a tier lacks backup data, preserve its score order.
  const incomplete = new Set(options.filter((o) => o.lossSeconds === null).map((o) => o.tier));
  return (a: Candidate, b: Candidate) =>
    a.tier - b.tier ||
    Number(a.liveProblem) - Number(b.liveProblem) ||
    Number(b.onTime) - Number(a.onTime) ||
    (night ? a.option.walk_s - b.option.walk_s : 0) ||
    (incomplete.has(a.tier)
      ? 0
      : a.arrive - b.arrive + 1000 * ((a.lossSeconds ?? 0) - (b.lossSeconds ?? 0))) ||
    b.score - a.score ||
    a.arrive - b.arrive ||
    a.option.walk_s - b.option.walk_s;
}

/** A quicker trip has to save this much, after counting the time likely lost, to be offered. */
const WORTH_IT_S = 10 * 60;

/**
 * The quicker trip worth offering beside the best one, if any. Never one that's usually
 * unreliable, or one whose likely lost time is unknown. When the best trip's own lost time
 * is unknown it counts as none, so the saving is never overstated.
 */
function fasterTrip<T extends ReturnType<typeof timing>>(options: T[], best: T) {
  const target = best.arrive + 1000 * ((best.lossSeconds ?? 0) - WORTH_IT_S);
  const likely = (o: T) => o.arrive + 1000 * (o.lossSeconds ?? Infinity);
  return options
    .filter(
      (o) =>
        o !== best &&
        o.tier < 2 &&
        likely(o) <= target &&
        best.arrive - o.arrive >= 1000 * WORTH_IT_S,
    )
    .sort((a, b) => likely(a) - likely(b))[0];
}

/** "1 in 5", or "3 in 10" when that is closer. */
export function share(percent: number): [number, number] {
  const n = Math.max(1, Math.round(100 / percent)),
    tenths = Math.round(percent / 10);
  return Math.abs(100 / n - percent) <= Math.abs(tenths * 10 - percent) ? [1, n] : [tenths, 10];
}

export const walkMinutes = (o: PlanOption) => Math.ceil(o.walk_s / 60);
export const transfers = (o: PlanOption) => o.legs.filter((l) => l.type === "bus").length - 1;

export type Lost = "problem" | "gone";

/**
 * Take in fresh results without moving the list someone is reading: trips keep their
 * places and get their new times. `changed` means the fresh list differs, and `lost`
 * says which trips on screen are no longer in it.
 */
export function settle(
  shown: Plan,
  fresh: Plan,
): { plan: Plan; changed: boolean; lost: Record<string, Lost> } {
  const keys = fresh.options.map(journeyKey);
  const same =
    keys.length === shown.options.length &&
    shown.options.every((o, i) => journeyKey(o) === keys[i]) &&
    fresh.best === shown.best &&
    fresh.faster === shown.faster;
  if (same || !shown.options.length) return { plan: fresh, changed: false, lost: {} };

  const troubled = new Map((fresh.possibleNoShows ?? []).map((leg) => [leg.trip_id, leg.live]));
  const lost: Record<string, Lost> = {};
  const options = shown.options.map((option) => {
    const key = journeyKey(option);
    const next = keys.indexOf(key);
    if (next >= 0) return fresh.options[next];
    const legs = option.legs.map((leg) =>
      leg.type === "bus" && troubled.has(leg.trip_id)
        ? { ...leg, live: troubled.get(leg.trip_id)! }
        : leg,
    );
    const problem = legs.some(
      (leg) => leg.type === "bus" && (leg.live.ghost_reason || leg.live.possible_no_show),
    );
    lost[key] = problem ? "problem" : "gone";
    return { ...option, legs };
  });
  // Everything on screen has simply left: there is nothing worth holding still.
  if (options.every((o) => lost[journeyKey(o)] === "gone"))
    return { plan: fresh, changed: false, lost: {} };
  const { best, faster } = shown;
  return { plan: { ...fresh, options, best, faster }, changed: true, lost };
}

export function rank(plan: Plan, prefs: Preferences, now = Date.parse(plan.server_time)): Plan {
  // A cached walk-only suggestion must respect a newly reduced limit too.
  if (
    plan.note === "walk" &&
    (prefs.accessible || prefs.transit !== "all" || plan.walk_only_s > prefs.walk * 60)
  )
    return { ...plan, note: null, options: [] };
  const warnings = new Map<string, RideLeg>();
  const candidates = plan.options
    .filter((o) => o.walk_s <= prefs.walk * 60)
    .filter((o) =>
      o.legs.every((leg) => {
        if (leg.type === "walk") return true;
        if (leg.on_board) return !prefs.accessible || leg.alight.wheelchair === true;
        if (prefs.transit === "bus" && leg.route_type !== 3) return false;
        if (prefs.transit === "metro" && leg.route_type !== 1 && leg.route_type !== 2) return false;
        return (
          !prefs.accessible ||
          (leg.wheelchair === true &&
            leg.board.wheelchair === true &&
            leg.alight.wheelchair === true)
        );
      }),
    )
    .filter((o) => {
      const suspects = o.legs.filter(
        (l): l is RideLeg =>
          l.type === "bus" &&
          ((l.live.status === "not_tracking" && l.live.possible_no_show === true) ||
            !!l.live.ghost_reason),
      );
      for (const leg of suspects) warnings.set(leg.trip_id, leg);
      return !suspects.length;
    })
    .filter((o) => reachable(o, now, prefs.roomy ? ROOMY_CHANGE_S : CHANGE_S))
    .map((option) => ({ option, ...timing(option) }));
  const reliable = byReliability(candidates, prefs.night);
  const best = [...candidates].sort(reliable)[0];
  const faster = best && !prefs.night ? fasterTrip(candidates, best) : undefined;
  candidates.sort(
    prefs.priority === "reliable"
      ? reliable
      : prefs.priority === "walk"
        ? (a, b) => walkMinutes(a.option) - walkMinutes(b.option) || reliable(a, b)
        : prefs.priority === "transfers"
          ? (a, b) => transfers(a.option) - transfers(b.option) || reliable(a, b)
          : (a, b) => a.arrive - b.arrive || a.tier - b.tier || a.option.walk_s - b.option.walk_s,
  );
  return {
    ...plan,
    possibleNoShows: [...warnings.values()],
    options: candidates.map((c) => c.option),
    best: best && journeyKey(best.option),
    faster: faster && journeyKey(faster.option),
  };
}

export function streetStop(name?: string | null) {
  return /\b(av|ave|avenue|blvd|boulevard)\b/i.test(name ?? "");
}

// Keep one dependable reference even when the rider sorts by arrival time.
export function recommendation(options: PlanOption[], night: boolean) {
  const ranked = options.map((option) => ({ option, ...timing(option) }));
  return ranked.sort(byReliability(ranked, night))[0];
}

export function journeyKey(option: PlanOption | null) {
  return JSON.stringify(
    option?.legs
      .filter((l): l is RideLeg => l.type === "bus")
      .map((l) =>
        // The last stop a moving bus reached keeps changing; it's still the same trip.
        l.on_board
          ? [l.trip_id, l.alight.stop_id, l.alight.at]
          : [l.trip_id, l.board.stop_id, l.board.at, l.alight.stop_id, l.alight.at],
      ) ?? [],
  );
}
