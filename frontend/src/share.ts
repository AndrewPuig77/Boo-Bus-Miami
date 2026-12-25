// Share my ride: what the rider's phone sends, and how a shared ride reads to whoever has the link.
import type { LatLon, LiveMode, RideLeg } from "./api";
import type { GuideStep } from "./guide";

export type Phase = "to_stop" | "waiting" | "riding" | "last_walk" | "arrived";
export interface Progress {
  /** Which ride of the trip, from 0. */
  ride: number;
  phase: Phase;
}

/** Where the rider is on the trip, from the guide's step. */
export function progressOf(step: GuideStep): Progress {
  if (step.kind === "board") return { ride: (step.part - 1) / 2, phase: "waiting" };
  if (step.kind === "ride") return { ride: (step.part - 1) / 2, phase: "riding" };
  return step.next
    ? { ride: step.part / 2, phase: "to_stop" }
    : { ride: Math.max(0, step.part / 2 - 1), phase: "last_walk" };
}

export interface SharedStop extends LatLon {
  name: string | null;
}
export interface SharedLeg extends Pick<RideLeg, "trip_id" | "route" | "route_type"> {
  /** The stops the ride still goes between, by their place in the trip. */
  path: [number, number] | null;
  off: SharedStop | null;
}
export interface SharedView {
  server_time: string;
  mode: LiveMode;
  name: string | null;
  phase: Phase;
  ride: number;
  arrive_at: string;
  /** The next bus may leave before this one gets there. */
  tight: boolean;
  destination: SharedStop | null;
  rides: SharedLeg[];
  bus: (LatLon & { gps_age_s: number; picked_up: boolean; passed: boolean }) | null;
  location: (LatLon & { accuracy: number; age_s: number }) | null;
}

export type Situation = Phase | "maybe_on" | "passed" | "overdue";
const OVERDUE_MS = 5 * 60_000;

/**
 * What can honestly be said about the rider. Their phone may have been locked for a while, so
 * the bus can be ahead of what it last reported.
 */
export function situation(view: SharedView, now: number): Situation {
  const { phase, bus } = view;
  if (phase === "arrived") return phase;
  if (phase === "riding" && bus?.passed) return "passed";
  if (now - Date.parse(view.arrive_at) > OVERDUE_MS) return "overdue";
  if ((phase === "to_stop" || phase === "waiting") && bus?.picked_up) return "maybe_on";
  return phase;
}

/** `none`: this part of the trip has no bus to follow. */
export type BusSignal = "live" | "lost" | "unseen" | "no_data" | "none";
export const LOST_AFTER_S = 180;

/** `since`: seconds since the view was fetched. */
export function busSignal(view: SharedView, since: number): BusSignal {
  if (view.phase === "last_walk" || view.phase === "arrived") return "none";
  if (view.mode === "down") return "no_data";
  if (!view.bus) return "unseen";
  return view.bus.gps_age_s + since > LOST_AFTER_S ? "lost" : "live";
}

/** The rider's phone sends its place every 20 seconds; past this it's locked or put away. */
export const PLACE_OLD_AFTER_S = 90;
