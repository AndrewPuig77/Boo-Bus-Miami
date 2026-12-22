// A trip as one step at a time: walk, get on, ride, walk, until the door.
import type { LatLon, PlanOption, RideLeg } from "./api";

/** `part` orders the pieces on the map: even numbers are walks, odd ones are rides. */
export type GuideStep =
  | {
      kind: "walk";
      part: number;
      from: LatLon;
      to: LatLon;
      name: string | null;
      seconds: number;
      next?: RideLeg;
    }
  | { kind: "board"; part: number; ride: RideLeg }
  | { kind: "ride"; part: number; ride: RideLeg };

export function guideSteps(option: PlanOption, from: LatLon, to: LatLon): GuideStep[] {
  const steps: GuideStep[] = [];
  let at = from;
  let rides = 0;
  option.legs.forEach((leg, i) => {
    if (leg.type === "bus") {
      const part = 2 * rides++ + 1;
      if (!leg.on_board) steps.push({ kind: "board", part, ride: leg });
      steps.push({ kind: "ride", part, ride: leg });
      at = leg.alight;
    } else if (leg.duration_s) {
      const next = option.legs[i + 1];
      steps.push({
        kind: "walk",
        part: 2 * rides,
        from: at,
        to: leg.to ?? to,
        name: leg.to ? (leg.to.name ?? leg.to.stop_id) : null,
        seconds: leg.duration_s,
        next: next?.type === "bus" ? next : undefined,
      });
    }
  });
  return steps;
}

const METRES = 111_320;
export function metres(a: LatLon, b: LatLon): number {
  const narrow = Math.cos((a.lat * Math.PI) / 180);
  return METRES * Math.hypot(a.lat - b.lat, (a.lon - b.lon) * narrow);
}

/** Metres from a point to the nearest part of a [lat, lon] line. */
export function offLine(p: LatLon, line: [number, number][]): number {
  const narrow = Math.cos((p.lat * Math.PI) / 180);
  const xy = line.map(([lat, lon]) => [(lon - p.lon) * narrow, lat - p.lat]);
  let best = xy.length === 1 ? Math.hypot(xy[0][0], xy[0][1]) : Infinity;
  for (let i = 1; i < xy.length; i++) {
    const [ax, ay] = xy[i - 1];
    const dx = xy[i][0] - ax,
      dy = xy[i][1] - ay;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return METRES * best;
}

// A fix looser than this could put someone on the next street.
const MAX_ACCURACY_M = 80;

/** Whether the rider's position shows this step is finished. */
export function finished(
  step: GuideStep,
  here: LatLon & { accuracy: number },
  line: [number, number][],
): boolean {
  if (here.accuracy > MAX_ACCURACY_M) return false;
  if (step.kind === "walk") return metres(here, step.to) <= 30;
  if (step.kind === "ride") return metres(here, step.ride.alight) <= 60;
  // Well past the stop and still on the route: they're riding, not waiting.
  return metres(here, step.ride.board) > 200 && offLine(here, line) <= 60;
}
