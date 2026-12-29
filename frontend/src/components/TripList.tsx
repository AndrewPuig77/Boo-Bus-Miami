import type { ComponentProps } from "react";

import type { PlanOption } from "../api";
import { tr } from "../language";
import { journeyKey, timing, type Lost, type Preferences, type Priority } from "../ranking";
import { FasterNote, TripSummary } from "./TripChoice";

const ORDERS: [Priority, string][] = [
  ["reliable", tr("Best overall", "Mejor en general")],
  ["earliest", tr("Arrives first", "Llega antes")],
  ["walk", tr("Less walking", "Caminar menos")],
  ["transfers", tr("Fewer transfers", "Menos transbordos")],
];

/** How the quicker trip compares with the best one, once both still work. */
function compare(best: PlanOption, faster: PlanOption) {
  const [a, b] = [timing(best), timing(faster)];
  return {
    savesMin: Math.round((a.arrive - b.arrive) / 60000),
    // Fresh times can end the advantage while the trip is still held on screen.
    lessReliable: b.tier > a.tier || b.score < a.score,
  };
}

/** The trips found, with the best one first and the quicker one beside it. */
export function TripList({
  options,
  best,
  faster,
  reference,
  lost,
  preferences,
  onPreferences,
  onOpen,
}: {
  options: PlanOption[];
  best: PlanOption;
  faster?: PlanOption;
  /** What the other trips are described against. */
  reference: ComponentProps<typeof TripSummary>["best"] & { tier: number };
  lost: Record<string, Lost>;
  preferences: Preferences;
  onPreferences: (next: Preferences) => void;
  onOpen: (option: PlanOption) => void;
}) {
  const { priority } = preferences;
  const lostOf = (option: PlanOption) => lost[journeyKey(option)];
  // Best overall puts the best trip first and the quicker one next; other orders are as sorted.
  const ordered =
    priority === "reliable"
      ? [best, ...(faster ? [faster] : []), ...options.filter((o) => o !== best && o !== faster)]
      : options;
  const listed = ordered.filter((o) => !(o === best && lostOf(o)));
  if (!listed.length) return null;

  const compared = faster && !lostOf(best) && !lostOf(faster) ? compare(best, faster) : null;
  // Side by side only while the quicker one is still quicker.
  const pair = compared && compared.savesMin > 0 ? compared : null;
  const directions = (option: PlanOption, main: boolean) => (
    <button
      type="button"
      className={`big-button ${main ? "big-button--main" : ""}`}
      onClick={() => onOpen(option)}
    >
      {tr("See directions", "Ver indicaciones")}
    </button>
  );

  const card = (option: PlanOption) => {
    const key = journeyKey(option);
    if (option === best)
      return (
        <li
          key={key}
          data-key={key}
          className={`card card--best ${reference.tier ? "card--unsure" : ""}`}
        >
          <h2>
            {pair?.lessReliable
              ? tr("Best trip: most reliable", "Mejor viaje: más confiable")
              : tr("Best trip", "Mejor viaje")}
          </h2>
          <TripSummary option={option} best={reference} view="best" />
          {directions(option, true)}
        </li>
      );
    if (option === faster)
      return (
        <li key={key} data-key={key} className="card card--faster">
          {!pair && !lostOf(option) && <h2>{tr("Another trip", "Otro viaje")}</h2>}
          {pair && (
            <>
              <h2>
                {pair.lessReliable
                  ? tr("Faster, but less reliable", "Más rápido, pero menos confiable")
                  : tr("Faster trip", "Viaje más rápido")}
              </h2>
              <strong className="card__saves">
                {tr("Saves", "Ahorra")} {pair.savesMin} min
              </strong>
            </>
          )}
          <TripSummary option={option} best={reference} lost={lostOf(option)} view="faster" />
          {!lostOf(option) && (
            <>
              <FasterNote option={option} />
              {directions(option, false)}
            </>
          )}
        </li>
      );
    return (
      <li key={key} data-key={key} className="trip">
        <button type="button" className="trip__head" onClick={() => onOpen(option)}>
          <TripSummary option={option} best={reference} lost={lostOf(option)} />
        </button>
      </li>
    );
  };

  return (
    <section className="card card--trips">
      <h2>
        {tr("Trips", "Viajes")} <small>({listed.length})</small>
      </h2>
      {options.length > 1 && (
        <div className="show-first" role="group" aria-label={tr("Show first", "Mostrar primero")}>
          <strong>{tr("Show first:", "Mostrar primero:")}</strong>
          {ORDERS.map(([order, label]) => (
            <button
              key={order}
              type="button"
              className="big-button"
              aria-pressed={priority === order}
              onClick={() => onPreferences({ ...preferences, priority: order })}
            >
              {priority === order && "✓ "}
              {label}
            </button>
          ))}
        </div>
      )}
      <ul className="trips">{listed.map(card)}</ul>
    </section>
  );
}
