import type { RideLeg } from "../api";
import { capital, clockTime, rideName, tidyName, toward } from "../format";
import { AT_STOP_M, type Arrival } from "../guide";
import { tr } from "../language";
import { liveDelay } from "../ranking";
import { minutes } from "./TripPlanner";

export interface Wait {
  ride: RideLeg;
  where: Exclude<Arrival, { kind: "passed" }>;
  /** When the bus should be here, live if known, in ms. */
  leaves: number;
  now: number;
  /** It hasn't moved in a while. */
  stuck: boolean;
  /** How much of the way, or of the wait, is behind: 0 to 1. */
  done: number;
  /** It was on the map during this wait, but isn't sending its position anymore. */
  lost: boolean;
  /** Stops marked on the bar before the rider's. */
  marks: number;
}

/** The wait in a few words: the big one, and what goes beside it. */
export function waitWords({ ride, where, leaves, now, stuck, lost }: Wait) {
  const clock = clockTime(new Date(leaves).toISOString());
  const scheduled = tr("scheduled", "programado");
  if (where.kind === "unseen") {
    const due = liveDelay(ride) === null ? scheduled : tr("expected", "estimado");
    const signal = lost
      ? tr("GPS signal lost", "se perdió la señal GPS")
      : tr("no GPS signal yet", "aún sin señal GPS");
    // Trains don't share their position at all.
    return { time: clock, note: ride.route_type === 3 ? `${due} · ${signal}` : due };
  }
  const stops =
    where.stops === null
      ? ""
      : where.stops === 1
        ? where.away <= AT_STOP_M
          ? tr("already at your stop", "ya está en tu parada")
          : tr("your stop is next", "tu parada es la próxima")
        : tr(`${where.stops} stops away`, `a ${where.stops} paradas`);
  if (stuck) return { time: tr("Not moving", "Sin moverse"), note: stops };
  if (where.kind === "arriving")
    return {
      time: tr("Arriving now", "Ya llega"),
      note: tr("Look for ", "Busca el ") + rideName(ride.route, ride.route_type),
    };
  if (liveDelay(ride) === null)
    return { time: clock, note: [scheduled, stops].filter(Boolean).join(" · ") };
  const wait = leaves - now;
  return {
    time: wait < 30_000 ? tr("Any minute", "En cualquier momento") : minutes(wait / 1000),
    note: stops,
  };
}

/** Waiting at the stop: when the bus comes, and how far it is. */
export function Arriving(wait: Wait) {
  const { ride, where, stuck, done, marks } = wait;
  const { time, note } = waitWords(wait);
  const seen = where.kind !== "unseen";
  const bound = toward(ride);
  const stop = ride.board.name ? tidyName(ride.board.name) : ride.board.stop_id;
  const name = capital(rideName(ride.route, ride.route_type));
  const tone = !seen ? "arriving--plan" : stuck ? "arriving--stuck" : "";
  return (
    <div className={`arriving ${tone}`}>
      <div className="arriving__words">
        <strong>{time}</strong>
        <span>{note}</span>
      </div>
      <div
        className={`wait-bar ${where.kind === "arriving" && !stuck ? "wait-bar--here" : ""}`}
        aria-hidden="true"
      >
        <div className="wait-bar__track">
          <i style={{ width: `${done * 100}%` }} />
          {Array.from({ length: marks }, (_, i) => {
            const at = (i + 1) / (marks + 1);
            return (
              <u key={i} className={done >= at ? "passed" : ""} style={{ left: `${at * 100}%` }} />
            );
          })}
          <b>
            <svg viewBox="0 0 24 24">
              <rect x="4" y="4" width="16" height="13" rx="3" />
              <path d="M6 10.500h12" />
              <circle cx="8" cy="19" r="2" />
              <circle cx="16" cy="19" r="2" />
            </svg>
          </b>
        </div>
        <div className="wait-bar__ends">
          <span>{seen ? name : tr("Waiting", "Esperando")}</span>
          <span>{seen ? tr("Your stop", "Tu parada") : tr("Get on", "Sube")}</span>
        </div>
      </div>
      <span>{[name + (bound && tr(" to ", " hacia ") + bound), stop].join(" · ")}</span>
    </div>
  );
}
