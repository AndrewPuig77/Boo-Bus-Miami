// What a rider should know before trusting a trip, in words.

import type { PlanOption, RideLeg } from "./api";
import { notMovingAdvice } from "./components/GhostTag";
import { capital, delayText, rideName, routeName } from "./format";
import { tr } from "./language";

// A route that misses at least this share of its trips gets a warning.
export const GHOST_WARNING_PCT = 10;
const LATE_WARNING_S = 5 * 60;

export const isVeryLate = (leg: RideLeg) => leg.live.ghost_reason === "late";

export function ghostHeadline(leg: RideLeg): string {
  const ride = rideName(leg.route, leg.route_type);
  const name = capital(leg.route_type === 3 ? tr("", "el ") + ride : ride);
  switch (leg.live.ghost_reason) {
    case "stopped":
      return name + tr(" isn't moving. Don't wait for it.", " no se mueve. No lo esperes.");
    case "late":
      return (
        name +
        tr(
          " is very late. The next bus may come first.",
          " va muy tarde. El siguiente podría llegar antes.",
        )
      );
    case undefined:
    case null:
      return name + tr(" may not come.", " podría no pasar.");
    default:
      return name + tr(" had a problem. Don't wait for it.", " tuvo un problema. No lo esperes.");
  }
}

type Alert = { tone: "good" | "warn"; text: string };

/** The most important few: live state and the route's record. */
export function tripAlerts(option: PlanOption): Alert[] {
  const out: Alert[] = [];
  const rides = option.legs.filter((l): l is RideLeg => l.type === "bus");
  const first = rides[0];
  if (first?.live.status === "tracking" && first.live.delay_s === null) {
    out.push({
      tone: "good",
      text: tr("Live tracking available", "Seguimiento en vivo disponible"),
    });
  } else if (first?.live.status === "not_tracking") {
    out.push({
      tone: "warn",
      text: tr(
        `No ${modeWord(first)} is on the road for this trip yet`,
        "Aún no se detecta este viaje",
      ),
    });
  }
  for (const r of rides) {
    const label = routeName(r.route);
    if (r.live.not_moving)
      out.push({
        tone: "warn",
        text: label + ": " + notMovingAdvice(),
      });
    const ghost = r.on_board ? null : r.record?.ghost_pct;
    if (ghost != null && ghost >= GHOST_WARNING_PCT) {
      out.push({
        tone: "warn",
        text: tr(
          `${label} often doesn't show up (${Math.round(ghost)}% of trips)`,
          `${label} no llegó en el ${Math.round(ghost)}% de los viajes`,
        ),
      });
    }
    const running = r.live.route_running_late_s;
    if (r.live.delay_s == null && running != null && running > LATE_WARNING_S) {
      out.push({
        tone: "warn",
        text: label + tr(" is running about ", " · ") + delayText(running),
      });
    }
  }
  return out.slice(0, 3);
}

function modeWord(leg: RideLeg): string {
  return leg.route_type === 3 ? tr("bus", "autobús") : tr("train", "tren");
}
