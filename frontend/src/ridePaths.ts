// The streets or tracks each ride follows, fetched once per ride when it's drawn.

import { useEffect, useState } from "react";

import { fetchRidePath, type RideLeg } from "./api";
import { lineFrom } from "./arrows";

type Line = [number, number][];
const known = new Map<string, Line>();
const asking = new Set<string>();
const keyOf = (r: RideLeg) => `${r.trip_id}|${r.board.sequence}|${r.alight.sequence}`;

/** Each ride's line. Until its real path is known, straight lines from stop to stop. */
export function useRidePaths(rides: RideLeg[]): (ride: RideLeg) => Line {
  const [, redraw] = useState(0);
  const keys = rides.map(keyOf).join();
  useEffect(() => {
    let current = true;
    for (const r of rides) {
      const key = keyOf(r);
      if (known.has(key) || asking.has(key)) continue;
      if (r.board.sequence == null || r.alight.sequence == null) continue;
      asking.add(key);
      fetchRidePath(r.trip_id, r.board.sequence, r.alight.sequence)
        .then((line) => {
          if (line.length < 2) return;
          known.set(key, line);
          if (current) redraw((n) => n + 1);
        })
        .catch(() => {}) // The straight lines stay.
        .finally(() => asking.delete(key));
    }
    return () => {
      current = false;
    };
  }, [keys]);
  return (r) => {
    const line = known.get(keyOf(r));
    if (!line) return r.path;
    // A bus being ridden is already partway along.
    return r.on_board && r.path.length ? lineFrom(line, r.path[0]) : line;
  };
}
