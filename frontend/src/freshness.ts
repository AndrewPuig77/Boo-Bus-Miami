// How much to trust a bus's position, from how old its GPS fix is.
// Ages are measured against the server's clock so a wrong laptop clock can't skew them.

import type { DotShape } from "./dots";
import { tr } from "./language";

type Freshness = "live" | "recent" | "stale" | "lost";

export const FRESHNESS: Record<
  Freshness,
  { label: string; color: string; maxAgeS: number; shape?: DotShape }
> = {
  live: { label: tr("Under 1 min", "Menos de 1 min"), color: "#16a34a", maxAgeS: 60 },
  recent: { label: "1–3 min", color: "#ca8a04", maxAgeS: 180, shape: "diamond" },
  stale: { label: "3–10 min", color: "#ea580c", maxAgeS: 600, shape: "square" },
  lost: {
    label: tr("Over 10 min", "Más de 10 min"),
    color: "#6b7280",
    maxAgeS: Infinity,
    shape: "ring",
  },
};

export const FRESHNESS_ORDER: Freshness[] = ["live", "recent", "stale", "lost"];

export function freshnessOf(ageS: number): Freshness {
  return FRESHNESS_ORDER.find((f) => ageS <= FRESHNESS[f].maxAgeS) ?? "lost";
}

export function formatAge(ageS: number): string {
  const s = Math.max(0, Math.round(ageS));
  if (s < 60) return tr(`${s}s ago`, `hace ${s} s`);
  const m = Math.floor(s / 60);
  if (m < 60) return tr(`${m} min ago`, `hace ${m} min`);
  const h = Math.floor(m / 60);
  return tr(`${h} h ${m % 60} min ago`, `hace ${h} h ${m % 60} min`);
}
