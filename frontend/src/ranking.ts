import type { Plan, PlanOption, RideLeg } from "./api";

export type Priority = "reliable" | "earliest";
export type Preferences = {
  transit: "all" | "bus" | "metro";
  accessible: boolean;
  walk: number;
  night: boolean;
  priority: Priority;
};
export const defaults: Preferences = {
  transit: "all",
  accessible: false,
  walk: 35,
  night: false,
  priority: "reliable",
};

export function liveDelay(leg: RideLeg) {
  if (leg.live.status !== "tracking" || (leg.live.gps_age_s ?? 0) >= 300) return null;
  return leg.live.delay_s;
}

export function delay(leg: RideLeg) {
  return liveDelay(leg) ?? 0;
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
  if (liveDelay(ride) == null) return samples;
  const shift = delay(ride) - samples[Math.floor(samples.length / 2)];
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
  let transfer = 100,
    walk = 0,
    previous: RideLeg | undefined;
  for (const leg of legs) {
    if (leg.type === "walk") {
      walk += leg.duration_s;
      continue;
    }
    if (previous) transfer *= value("transfer", connectionChance(previous, leg, walk)) / 100;
    previous = leg;
    walk = 0;
  }
  const factors = {
    show: weakest("show"),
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
  const tier =
    score >= 80 && !uncertain
      ? 0
      : score < 60 && (!missing.has("show") || !missing.has("punctual"))
        ? 2
        : 1;
  return { score, tier, factors, missing };
}

export function risk(leg: RideLeg) {
  return reliability([leg]).tier;
}

export function timing(option: PlanOption) {
  const rides = option.legs.filter((leg): leg is RideLeg => leg.type === "bus");
  const first = rides[0],
    last = rides.at(-1);
  const { tier, score } = reliability(option.legs);
  return {
    tier,
    score,
    leave: Date.parse(option.leave_at) + (first ? delay(first) * 1000 : 0),
    arrive: Date.parse(option.arrive_at) + (last ? delay(last) * 1000 : 0),
    live: rides.some((r) => liveDelay(r) != null),
  };
}

// Walk to the first stop and allow the same two-minute change buffer as the API.
function reachable(option: PlanOption, now: number) {
  let ready = now;
  for (const leg of option.legs) {
    if (leg.type === "walk") ready += leg.duration_s * 1000;
    else {
      if (Date.parse(leg.board.at) + delay(leg) * 1000 < ready) return false;
      ready = Date.parse(leg.alight.at) + (delay(leg) + 120) * 1000;
    }
  }
  return true;
}

export function rank(plan: Plan, prefs: Preferences, now = Date.parse(plan.server_time)): Plan {
  // A cached walk-only suggestion must respect a newly reduced limit too.
  if (
    plan.note === "walk" &&
    (prefs.accessible || prefs.transit !== "all" || plan.walk_only_s > prefs.walk * 60)
  )
    return { ...plan, note: null, options: [] };
  const candidates = plan.options
    .filter((o) => o.walk_s <= prefs.walk * 60 && reachable(o, now))
    .filter((o) =>
      o.legs.every((leg) => {
        if (leg.type === "walk") return true;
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
    .map((option) => ({ option, ...timing(option) }));
  candidates.sort(
    (a, b) =>
      (prefs.priority === "reliable" ? a.tier - b.tier : 0) ||
      (prefs.night && prefs.priority === "reliable" ? a.option.walk_s - b.option.walk_s : 0) ||
      (prefs.priority === "reliable" ? b.score - a.score : 0) ||
      a.arrive - b.arrive ||
      a.tier - b.tier ||
      a.option.walk_s - b.option.walk_s,
  );
  return { ...plan, options: candidates.map((c) => c.option) };
}

export function streetStop(name?: string | null) {
  return /\b(av|ave|avenue|blvd|boulevard)\b/i.test(name ?? "");
}

// Keep one dependable reference even when the rider sorts by arrival time.
export function recommendation(options: PlanOption[], night: boolean) {
  const ranked = options.map((option) => ({ option, ...timing(option) }));
  return ranked.sort(
    (a, b) =>
      a.tier - b.tier ||
      (night ? a.option.walk_s - b.option.walk_s : 0) ||
      b.score - a.score ||
      a.arrive - b.arrive,
  )[0];
}
