import type { RideLeg } from "../api";
import { clockTime } from "../format";
import { tr } from "../language";
import type { Lost } from "../ranking";
import { ghostHeadline, isVeryLate } from "../tripWarnings";
import { Caution } from "./Caution";

/** The trip on screen has stopped working: why, and the way to the ones that still do. */
export function TripTrouble({
  why,
  legs,
  othersWork,
  onShowNewer,
}: {
  why: Lost;
  /** The rides to blame. */
  legs: RideLeg[];
  othersWork: boolean;
  onShowNewer: () => void;
}) {
  return (
    <div className="card card--problem trip-trouble">
      {legs.map((leg) => (
        <h2 key={leg.trip_id} className="card__problem">
          {isVeryLate(leg) ? <Caution /> : "✕"} {ghostHeadline(leg)}
        </h2>
      ))}
      {why === "problem" ? (
        <p>{tr("This trip may not work now.", "Este viaje podría no funcionar ahora.")}</p>
      ) : (
        <h2>{tr("This trip is no longer available", "Este viaje ya no está disponible")}</h2>
      )}
      <button type="button" className="big-button big-button--main" onClick={onShowNewer}>
        {othersWork
          ? tr("See the new best trip", "Ver el nuevo mejor viaje")
          : tr("See what's available", "Ver qué hay disponible")}
      </button>
    </div>
  );
}

/** Buses that would have been part of a trip, but can't be counted on. */
export function BusProblems({
  legs,
  onCheckAgain,
}: {
  legs: RideLeg[];
  /** Set when there are no trips to show instead. */
  onCheckAgain?: () => void;
}) {
  if (!legs.length) return null;
  return (
    <section className="card" role="status">
      <h2 className="card__problem">
        {legs.every(isVeryLate) ? <Caution /> : "✕"} {tr("Bus problems", "Problemas de autobuses")}
      </h2>
      {legs.map((leg) => (
        <p key={leg.trip_id}>
          <strong>{ghostHeadline(leg)}</strong>{" "}
          <span className="card__quiet">
            {tr("Scheduled for", "Programado para las")} {clockTime(leg.board.at)}
          </span>
        </p>
      ))}
      {onCheckAgain && (
        <button type="button" className="big-button" onClick={onCheckAgain}>
          {tr("Check again", "Volver a comprobar")}
        </button>
      )}
    </section>
  );
}
