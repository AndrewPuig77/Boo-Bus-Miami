// Walking paths along real sidewalks and crossings, shared by the map and the directions.

import { useEffect, useState } from "react";

import { fetchWalk, type LatLon, type PlanOption, type Walk } from "./api";
import { metres } from "./guide";
import { WALK_MS, type Pace } from "./ranking";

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

const NEXT_DOOR_M = 60;
const known = new Map<string, Walk>();
const asking = new Map<string, Promise<Walk | null>>();
const failed = new Set<string>();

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
      .catch(() => {
        failed.add(key);
        return null;
      })
      .finally(() => asking.delete(key));
    asking.set(key, request);
  }
  return request;
}

/** Paths for these walks as they arrive. A missing one means only a rough line is known. */
export function useWalks(legs: WalkLeg[]): Map<string, Walk> {
  const [, redraw] = useState(0);
  // Next door needs no path. Between a station and its bus bays the mapped one can go the
  // long way around the block.
  const wanted = legs.filter((w) => metres(w.from, w.to) > NEXT_DOOR_M);
  const keys = wanted.map(walkKey).join("|");
  useEffect(() => {
    let current = true;
    for (const leg of wanted)
      if (!known.has(walkKey(leg)))
        void ask(leg).then(() => {
          if (current) redraw((n) => n + 1);
        });
    return () => {
      current = false;
    };
  }, [keys]);
  return known;
}

/** Whether a path was looked for and not found, so only a rough line can be drawn. */
export const noPath = (leg: WalkLeg) => !known.has(walkKey(leg)) && failed.has(walkKey(leg));

/** The planner's guess, or longer when the real path turns out to be. */
export const walkTime = (guess: number, path: Walk | undefined, pace: Pace) =>
  Math.max(guess, path ? path.distance_m / WALK_MS[pace] : 0);

/** "350 ft" or "0.4 mi". */
export function feetOrMiles(metres: number): string {
  const miles = metres / 1609.344;
  if (miles < 0.1) return `${Math.max(50, Math.round((metres * 3.28084) / 50) * 50)} ft`;
  return `${miles.toFixed(1)} mi`;
}
