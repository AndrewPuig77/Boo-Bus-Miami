// The key to the bus colors, with how many buses are in each.

import type { Vehicle } from "./api";
import type { DotShape } from "./dots";
import { FRESHNESS, FRESHNESS_ORDER, freshnessOf } from "./freshness";
import { LATENESS, LATENESS_ORDER, latenessOf, type ColorMode } from "./lateness";

export interface LegendItem {
  key: string;
  label: string;
  /** Shorter label for the key on the map. */
  short: string;
  color: string;
  shape?: DotShape;
  count: number;
}

export function legendFor(
  colorMode: ColorMode,
  shown: Vehicle[],
  delays: Record<string, number>,
  serverNow: number,
): LegendItem[] {
  if (colorMode === "lateness") {
    const c = Object.fromEntries(LATENESS_ORDER.map((k) => [k, 0]));
    for (const v of shown) if (v.trip_id !== null) c[latenessOf(delays[v.vehicle_id])]++;
    return LATENESS_ORDER.map((k) => ({ key: k, ...LATENESS[k], count: c[k] }));
  }
  const c = Object.fromEntries(FRESHNESS_ORDER.map((k) => [k, 0]));
  for (const v of shown) c[freshnessOf((serverNow - Date.parse(v.gps_ts)) / 1000)]++;
  return FRESHNESS_ORDER.map((k) => ({
    key: k,
    label: FRESHNESS[k].label,
    short: FRESHNESS[k].label,
    color: FRESHNESS[k].color,
    shape: FRESHNESS[k].shape,
    count: c[k],
  }));
}
