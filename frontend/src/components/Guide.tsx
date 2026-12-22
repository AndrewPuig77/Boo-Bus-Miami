import { clockTime, rideName, tidyName, toward, type RideLeg } from "../api";
import type { GuideStep } from "../guide";
import { tr } from "../language";
import { feetOrMiles, useWalks, walkKey, walkTime } from "../walks";
import { atTime } from "./TripChoice";
import { minutes } from "./TripPlanner";

export const WALK_COLOR = "#1d6ff2";
const stopName = (s: { name: string | null; stop_id: string }) =>
  s.name ? tidyName(s.name) : s.stop_id;
const rideColor = (r: RideLeg) => `#${r.route.color ?? "334155"}`;
const theRide = (r: RideLeg) => rideName(r.route, r.route_type);

/** The step to do now, in words, over the map. */
export function Guide({
  steps,
  index,
  arrive,
  stopsLeft,
  onStep,
  onEnd,
}: {
  steps: GuideStep[];
  index: number;
  /** When the trip ends, in ms. */
  arrive: number;
  /** Live, for a bus the rider said they're on. */
  stopsLeft?: number;
  onStep: (index: number) => void;
  onEnd: () => void;
}) {
  const step = steps[index];
  const walks = useWalks(step.kind === "walk" ? [step] : []);
  const last = index === steps.length - 1;
  let title: string;
  let detail: string;
  if (step.kind === "walk") {
    const to = step.name ? tidyName(step.name) : tr("your destination", "tu destino");
    const path = walks.get(walkKey(step));
    title = `${tr("Walk", "Camina")} ${minutes(walkTime(step.seconds, path))} ${tr("to", "hasta")} ${to}`;
    detail = [
      path && feetOrMiles(path.distance_m),
      step.next
        ? `${tr("Get on at", "Sube a las")} ${atTime(step.next.board.at, step.next)}`
        : `${tr("Arrive", "Llegada")} ${clockTime(new Date(arrive).toISOString())}`,
    ]
      .filter(Boolean)
      .join(" · ");
  } else if (step.kind === "board") {
    const r = step.ride;
    title = `${tr("Get on", "Sube:")} ${theRide(r)}`;
    detail = `${atTime(r.board.at, r)} · ${stopName(r.board)}${toward(r) ? tr(" · toward ", " · hacia ") + toward(r) : ""}`;
  } else {
    const r = step.ride;
    const n = stopsLeft ?? r.stops;
    title =
      n === 1
        ? tr("Get off at the next stop", "Baja en la próxima parada")
        : tr(`Ride ${n} stops, then get off`, `Viaja ${n} paradas y baja`);
    detail = `${stopName(r.alight)} · ${atTime(r.alight.at, r)}`;
  }
  return (
    <section
      className={`guide ${step.kind === "walk" ? "guide--walk" : ""}`}
      style={{ borderTopColor: step.kind === "walk" ? WALK_COLOR : rideColor(step.ride) }}
      aria-label={tr("Trip guide", "Guía del viaje")}
    >
      <div className="guide__top">
        <span>
          {tr("Step", "Paso")} {index + 1} {tr("of", "de")} {steps.length}
        </span>
        <button type="button" onClick={onEnd}>
          {tr("End guide", "Terminar guía")}
        </button>
      </div>
      <div className="guide__step" aria-live="polite">
        <strong>{title}</strong>
        <span>{detail}</span>
      </div>
      <div className="guide__buttons">
        <button type="button" disabled={index === 0} onClick={() => onStep(index - 1)}>
          ‹ {tr("Back", "Atrás")}
        </button>
        <button
          type="button"
          className="guide__next"
          onClick={() => (last ? onEnd() : onStep(index + 1))}
        >
          {last
            ? tr("I'm here", "Ya llegué")
            : step.kind === "board"
              ? tr("I'm on it ›", "Ya subí ›")
              : step.kind === "ride"
                ? tr("I got off ›", "Ya bajé ›")
                : tr("Next ›", "Siguiente ›")}
        </button>
      </div>
    </section>
  );
}
