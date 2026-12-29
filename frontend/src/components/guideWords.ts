// What the trip guide says: the step to do now, and any trouble with the next bus.

import type { GhostReason, RideLeg, Walk } from "../api";
import { clockTime, minutes, rideName, stopName, tidyName, toward } from "../format";
import type { GuideStep } from "../guide";
import { tr } from "../language";
import type { Pace } from "../ranking";
import { feetOrMiles, walkTime } from "../walks";
import { ghostAdvice, notMovingAdvice } from "./GhostTag";
import { atTime } from "./TripChoice";

/** "bus 9" or "Metrorail", for use in a sentence. */
export const theRide = (r: RideLeg) => rideName(r.route, r.route_type);

interface Trouble {
  full: string;
  /** What a rider has to know even with the guide put away. */
  short?: string;
}

/** Why the next bus may not be worth waiting for, the surest reason first. */
export function troubleWith(bus: {
  canceled: boolean;
  reason?: GhostReason;
  /** It hasn't moved for a while. */
  stopped: boolean;
  /** It has passed the stop, or was due some time ago. */
  gone: boolean;
  /** The rider is at the stop, waiting for it. */
  boarding: boolean;
}): Trouble | undefined {
  const notMoving = tr("Not moving", "Sin moverse");
  if (bus.canceled)
    return {
      full: tr("It was canceled.", "Fue cancelado."),
      short: tr("Canceled", "Cancelado"),
    };
  if (bus.reason) {
    const unseen = bus.reason === "unconfirmed" ? tr("May not come", "Podría no pasar") : undefined;
    const still = bus.stopped || bus.reason === "stopped" ? notMoving : undefined;
    return { full: ghostAdvice(bus.reason), short: unseen ?? still };
  }
  if (bus.stopped) return { full: notMovingAdvice(), short: notMoving };
  if (bus.gone)
    return {
      full:
        tr("It has probably left already.", "Probablemente ya pasó.") +
        (bus.boarding
          ? tr(" If you're on it, tap “I'm on it”.", " Si vas a bordo, toca “Ya subí”.")
          : ""),
      short: tr("Probably left", "Quizás ya pasó"),
    };
}

/** The step to do now, as a title and a line of detail. */
export function stepWords(
  step: GuideStep,
  now: {
    /** The way there on foot, once known. */
    path?: Walk;
    pace: Pace;
    /** When the trip ends, in ms. */
    arrive: number;
    /** Live, for a bus the rider said they're on. */
    stopsLeft?: number;
  },
): { title: string; detail: string } {
  if (step.kind === "walk") {
    const { path, pace, arrive } = now;
    const to = step.name ? tidyName(step.name) : tr("your destination", "tu destino");
    const then = step.next
      ? `${tr("Get on at", "Sube a las")} ${atTime(step.next.board.at, step.next)}`
      : `${tr("Arrive", "Llegada")} ${clockTime(arrive)}`;
    return {
      title: `${tr("Walk", "Camina")} ${minutes(walkTime(step.seconds, path, pace))} ${tr("to", "hasta")} ${to}`,
      detail: [path && feetOrMiles(path.distance_m), then].filter(Boolean).join(" · "),
    };
  }
  const { ride } = step;
  if (step.kind === "board") {
    const way = toward(ride) ? tr(" · toward ", " · hacia ") + toward(ride) : "";
    return {
      title: `${tr("Get on", "Sube:")} ${theRide(ride)}`,
      detail: `${atTime(ride.board.at, ride)} · ${stopName(ride.board)}${way}`,
    };
  }
  const stops = now.stopsLeft ?? ride.stops;
  return {
    title:
      stops === 1
        ? tr("Get off at the next stop", "Baja en la próxima parada")
        : tr(`Ride ${stops} stops, then get off`, `Viaja ${stops} paradas y baja`),
    detail: `${stopName(ride.alight)} · ${atTime(ride.alight.at, ride)}`,
  };
}
