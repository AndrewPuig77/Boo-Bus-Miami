// What a route's report card comes down to. No wording here, so it can be tested alone.

import type { RouteReport } from "./api";

type Hours = RouteReport["by_hour"];
export type Hour = Hours[number] & { on_time_pct: number };

const MIN_TRIPS = 20;
// Smaller differences between hours are mostly chance.
const MIN_SPREAD = 10;

/** Whether a rider can count on the route: does it come, and does it keep to time? */
export function verdict(
  report: Pick<RouteReport, "grade" | "showed_up_pct" | "on_time_pct">,
): "unknown" | "misses" | "good" | "mixed" | "late" {
  const { grade, showed_up_pct: came, on_time_pct: onTime } = report;
  if (!grade || came == null || onTime == null) return "unknown";
  if (came <= 90) return "misses";
  return onTime >= 80 ? "good" : onTime >= 60 ? "mixed" : "late";
}

/** The hours in order, from early morning until late at night as a service day runs. */
export const dayHours = (hours: Hours) =>
  hours
    .filter((h): h is Hour => h.on_time_pct != null)
    .sort((a, b) => ((a.hour + 20) % 24) - ((b.hour + 20) % 24));

/** The most and least punctual hours, or null when they are about the same. */
export function extremes(hours: Hours): { best: Hour; worst: Hour } | null {
  const sure = dayHours(hours)
    .filter((h) => h.judged >= MIN_TRIPS)
    .sort((a, b) => b.on_time_pct - a.on_time_pct);
  const [best, worst] = [sure[0], sure[sure.length - 1]];
  return sure.length > 1 && best.on_time_pct - worst.on_time_pct >= MIN_SPREAD
    ? { best, worst }
    : null;
}
