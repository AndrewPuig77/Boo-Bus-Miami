// Walking paths along real sidewalks and crossings, shared by the map and the directions.
import { useEffect, useState } from "react";

import { fetchWalk, type LatLon, type PlanOption, type Walk } from "./api";

export interface WalkLeg {
  from: LatLon;
  to: LatLon;
}

/** Each walk in a trip, in order: to the first stop (unless already riding), between rides, and to the destination. */
export function walkLegs(option: PlanOption | null, from: LatLon, to: LatLon): WalkLeg[] {
  const rides = option?.legs.filter((l) => l.type === "bus") ?? [];
  if (!rides.length) return [];
  const walks: WalkLeg[] = [];
  let at = from;
  for (const r of rides) {
    if (!r.on_board) walks.push({ from: at, to: r.board });
    at = r.alight;
  }
  walks.push({ from: at, to });
  return walks;
}

// About 10 metres: a phone's wandering GPS doesn't need a new path.
const spot = (p: LatLon) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;
export const walkKey = (w: WalkLeg) => `${spot(w.from)};${spot(w.to)}`;

const known = new Map<string, Walk>();
const asking = new Map<string, Promise<Walk | null>>();

function ask(leg: WalkLeg): Promise<Walk | null> {
  const key = walkKey(leg);
  const found = known.get(key);
  if (found) return Promise.resolve(found);
  let request = asking.get(key);
  if (!request) {
    request = fetchWalk(leg.from, leg.to)
      .then((walk) => {
        known.set(key, walk);
        return walk;
      })
      .catch(() => null)
      .finally(() => asking.delete(key));
    asking.set(key, request);
  }
  return request;
}

/** Paths for these walks as they arrive. A missing one means only a rough line is known. */
export function useWalks(legs: WalkLeg[]): Map<string, Walk> {
  const [, redraw] = useState(0);
  // The same stop needs no path.
  const wanted = legs.filter((w) => spot(w.from) !== spot(w.to));
  const keys = wanted.map(walkKey).join("|");
  useEffect(() => {
    let current = true;
    for (const leg of wanted)
      if (!known.has(walkKey(leg)))
        void ask(leg).then((walk) => {
          if (current && walk) redraw((n) => n + 1);
        });
    return () => {
      current = false;
    };
  }, [keys]);
  return known;
}

/** "350 ft" or "0.4 mi". */
export function feetOrMiles(metres: number): string {
  const miles = metres / 1609.344;
  if (miles < 0.1) return `${Math.max(50, Math.round((metres * 3.28084) / 50) * 50)} ft`;
  return `${miles.toFixed(1)} mi`;
}
