import type { Plan, PlanOption, RideLeg } from "./api";

export type Priority = "reliable" | "earliest";
export type Preferences = { walk: number; night: boolean; priority: Priority };
export const defaults: Preferences = { walk: 35, night: false, priority: "reliable" };

export function delay(leg: RideLeg) {
  return leg.live.status === "tracking" ? (leg.live.delay_s ?? 0) : 0;
}

// 0 green, 1 mixed/uncertain, 2 red. Never treat missing evidence as good service.
export function risk(leg: RideLeg) {
  const grade = leg.record?.grade;
  if (grade === "D" || grade === "F" || delay(leg) > 900) return 2;
  if (leg.live.status === "not_tracking" || delay(leg) > 300 || (leg.record?.ghost_pct ?? 0) >= 10)
    return 1;
  return grade === "A" || grade === "B" ? 0 : 1;
}

export function timing(option: PlanOption) {
  const rides = option.legs.filter((leg): leg is RideLeg => leg.type === "bus");
  const first = rides[0],
    last = rides.at(-1);
  const ratings = rides.map(risk);
  const tier = !ratings.length
    ? 1
    : ratings.every((v) => v === 0)
      ? 0
      : ratings.every((v) => v === 2)
        ? 2
        : 1;
  return {
    tier,
    leave: Date.parse(option.leave_at) + (first ? delay(first) * 1000 : 0),
    arrive: Date.parse(option.arrive_at) + (last ? delay(last) * 1000 : 0),
    live: rides.some((r) => r.live.status === "tracking" && r.live.delay_s != null),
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
  if (plan.note === "walk" && plan.walk_only_s > prefs.walk * 60)
    return { ...plan, note: null, options: [] };
  const candidates = plan.options
    .filter((o) => o.walk_s <= prefs.walk * 60 && reachable(o, now))
    .map((option) => ({ option, ...timing(option) }));
  candidates.sort(
    (a, b) =>
      (prefs.priority === "reliable" ? a.tier - b.tier : 0) ||
      (prefs.night && prefs.priority === "reliable" ? a.option.walk_s - b.option.walk_s : 0) ||
      a.arrive - b.arrive ||
      a.tier - b.tier ||
      a.option.walk_s - b.option.walk_s,
  );
  return { ...plan, options: candidates.map((c) => c.option) };
}

export function streetStop(name?: string | null) {
  return /\b(av|ave|avenue|blvd|boulevard)\b/i.test(name ?? "");
}
