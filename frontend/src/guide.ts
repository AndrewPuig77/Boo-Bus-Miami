// A trip as one step at a time: walk, get on, ride, walk, until the door.

import type { LatLon, PlanOption, RideLeg, Vehicle } from "./api";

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

/** The vehicle on a trip. Two can report the same one when one replaces the other. */
export function vehicleOn<V extends Pick<Vehicle, "trip_id" | "gps_ts">>(
  vehicles: Iterable<V>,
  trip_id: string,
): V | undefined {
  let newest: V | undefined;
  for (const v of vehicles)
    if (v.trip_id === trip_id && !(newest && Date.parse(newest.gps_ts) >= Date.parse(v.gps_ts)))
      newest = v;
  return newest;
}

/** The trip being followed isn't planned again, so its buses' live delays are filled in here. */
export function withDelays(
  option: PlanOption,
  vehicles: Pick<Vehicle, "trip_id" | "vehicle_id" | "gps_ts">[],
  delays: Record<string, number>,
): PlanOption {
  return {
    ...option,
    legs: option.legs.map((leg) => {
      const vehicle_id =
        leg.type === "bus" ? vehicleOn(vehicles, leg.trip_id)?.vehicle_id : undefined;
      if (leg.type !== "bus" || !vehicle_id || delays[vehicle_id] === undefined) return leg;
      // Only buses heard from lately have a delay, so how old the planned one was no longer counts.
      const live = { ...leg.live, status: "tracking" as const, vehicle_id, gps_age_s: 0 };
      return { ...leg, live: { ...live, delay_s: delays[vehicle_id] } };
    }),
  };
}

/** The next ride still to get on, even while on the one before: there's time to change plans. */
export function nextRide(steps: GuideStep[], index: number): RideLeg | undefined {
  return steps.slice(index).find((s) => s.kind === "board")?.ride;
}

// The bus can be a little behind its estimate, and the rider may be getting on right now.
const LEFT_AFTER_MS = 3 * 60_000;

/** Whether a bus expected at `leaves` (ms) has probably gone without the rider. */
export const probablyLeft = (leaves: number, now: number) => now - leaves > LEFT_AFTER_MS;

export type Arrival =
  /** No position for this bus lately: only the schedule is known. */
  | { kind: "unseen" }
  | { kind: "passed" }
  | { kind: "arriving" | "coming"; away: number; stops: number | null };

const GPS_MAX_AGE_MS = 3 * 60_000;
const ARRIVING_M = 400;
const ARRIVING_MS = 3 * 60_000;
// A bus still at the stop can already report the next one.
export const AT_STOP_M = 150;

/** Where the bus is on its way to the rider's stop, from its own position; `leaves` in ms. */
export function arrival(
  board: LatLon & { sequence?: number },
  bus: Pick<Vehicle, "lat" | "lon" | "gps_ts" | "current_stop_sequence"> | undefined,
  leaves: number,
  now: number,
): Arrival {
  if (!bus || now - Date.parse(bus.gps_ts) > GPS_MAX_AGE_MS) return { kind: "unseen" };
  const away = metres(bus, board);
  const heading = bus.current_stop_sequence;
  const left = heading == null || board.sequence == null ? null : board.sequence - heading + 1;
  if (left !== null && left < 1 && away > AT_STOP_M) return { kind: "passed" };
  const stops = left === null ? null : Math.max(1, left);
  // Near on the map isn't enough: a winding route passes close by long before it stops, and a
  // bus can wait at its first stop well before it leaves.
  const near = away <= ARRIVING_M && (stops ?? 1) <= 2 && leaves - now <= ARRIVING_MS;
  return { kind: near ? "arriving" : "coming", away, stops };
}

/** Most stops marked on the way to the rider's. */
const MAX_MARKS = 3;

/** How many stops to mark before the rider's: the first stop of a trip has none before it. */
export const stopMarks = (sequence: number | undefined) =>
  sequence == null ? 0 : Math.min(MAX_MARKS, Math.max(0, sequence - 1));

/** Where the bus was when it last passed a mark, or was first seen. */
export interface Passed {
  stops: number;
  away: number;
}

/**
 * How full a bar with `marks` stops on it is, 0 to 1. The bus passes a mark only when it says it
 * has passed that stop; in between, its distance moves the bar. The first part is for a bus
 * farther back than the first mark, however far that is.
 */
export function markedFill(marks: number, stops: number, away: number, from: Passed): number {
  const passed = Math.max(0, marks + 1 - stops);
  const next = Math.min(stops - 1, marks);
  // Stops are taken as evenly spaced: only the distance to the rider's is known.
  const stretch = (from.away * (from.stops - next)) / from.stops;
  const covered = stretch > 0 ? Math.min(1, Math.max(0, (from.away - away) / stretch)) : 1;
  return (passed + 0.12 + 0.76 * covered) / (marks + 1);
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
