import type { LatLon, PlanOption, RideLeg } from "../api";
import { clockTime, delayText, minutes, stopName, toward } from "../format";
import { tr } from "../language";
import { liveDelay, timing, type Pace } from "../ranking";
import { GHOST_WARNING_PCT } from "../tripWarnings";
import { useWalks, walkKey, walkTime } from "../walks";
import { atTime, RideIcon } from "./TripChoice";
import { WalkDistance, WalkReview } from "./WalkDetails";

/** A walk's minutes, corrected when its path turns out longer than the planner guessed. */
function WalkMinutes({
  from,
  to,
  guess,
  pace,
}: {
  from: LatLon;
  to: LatLon;
  guess: number;
  pace: Pace;
}) {
  const walk = useWalks([{ from, to }]).get(walkKey({ from, to }));
  return <>{minutes(walkTime(guess, walk, pace))}</>;
}

/** A route's grade in words: does it come, and does it keep to time? */
function recordText(record: NonNullable<RideLeg["record"]>): string | null {
  if (!record.grade) return null;
  if ((record.ghost_pct ?? 0) >= GHOST_WARNING_PCT)
    return tr("Often doesn't come", "A menudo no pasa");
  if (record.on_time_pct == null) return null;
  if (record.on_time_pct >= 80) return tr("Usually on time", "Suele ser puntual");
  if (record.on_time_pct >= 60) return tr("Sometimes not on time", "A veces no es puntual");
  return tr("Often not on time", "A menudo no es puntual");
}

// Below this, missing the bus costs little and needs no mention.
const LONG_GAP_S = 20 * 60;

/** When the next one comes, for a ride that would be a long wait to miss. */
function NextOne({ leg }: { leg: RideLeg }) {
  if (leg.on_board || (leg.next_departure_gap_s ?? 0) < LONG_GAP_S) return null;
  const at = clockTime(Date.parse(leg.board.at) + leg.next_departure_gap_s! * 1000);
  return (
    <div className="steps__next">
      {tr(
        `If you miss it, the next one is at ${at}`,
        `Si lo pierdes, el siguiente pasa a las ${at}`,
      )}
    </div>
  );
}

/** A trip written out: each walk and ride in order. */
export function Steps({
  option,
  from,
  to,
  night,
  pace,
}: {
  option: PlanOption;
  from: LatLon;
  to: LatLon;
  night: boolean;
  pace: Pace;
}) {
  const legs = option.legs;
  return (
    <ol className="steps">
      {legs.map((leg, i) => {
        if (leg.type === "walk") {
          const previous = legs[i - 1];
          if (!leg.duration_s && !leg.to) return null;
          if (!leg.duration_s && leg.to) {
            return (
              <li key={i} className="steps__item steps__item--walk">
                {tr("Stay at", "Quédate en")} {stopName(leg.to)}
              </li>
            );
          }
          return (
            <li key={i} className="steps__item steps__item--walk">
              {tr("Walk", "Camina")}{" "}
              <WalkMinutes
                from={previous?.type === "bus" ? previous.alight : from}
                to={leg.to ?? to}
                guess={leg.duration_s}
                pace={pace}
              />{" "}
              {tr("to", "hasta")}{" "}
              {leg.to ? <strong>{stopName(leg.to)}</strong> : tr("your destination", "tu destino")}
              <WalkDistance
                from={previous?.type === "bus" ? previous.alight : from}
                to={leg.to ?? to}
              />
              <WalkReview
                from={previous?.type === "bus" ? previous.alight : from}
                to={leg.to ?? to}
                night={night}
              />
              {!leg.to && (
                <span className="steps__time">
                  {" "}
                  {tr("· arrive", "· llegada")} {clockTime(timing(option).arrive)}
                </span>
              )}
            </li>
          );
        }
        const record = leg.record;
        return (
          <li key={i} className="steps__item steps__item--ride">
            <div className="steps__ride">
              <RideIcon leg={leg} />
              <span>
                {tr("toward", "hacia")} <strong>{toward(leg)}</strong>
              </span>
            </div>
            {!leg.on_board && record && recordText(record) && (
              <div className="steps__record">{recordText(record)}</div>
            )}
            <div>
              {leg.on_board ? (
                <strong>{tr("You're on it now", "Ya vas a bordo")}</strong>
              ) : (
                <>
                  {tr("Get on at", "Sube a las")} {atTime(leg.board.at, leg)}
                </>
              )}
              {liveDelay(leg) != null && leg.live.delay_s !== null && (
                <span className="steps__live" data-warning={Math.abs(leg.live.delay_s) >= 30}>
                  {" "}
                  {tr("· now", "· ahora")} {delayText(leg.live.delay_s)}
                </span>
              )}
            </div>
            <NextOne leg={leg} />
            {leg.live.status === "untracked" && (
              <div className="steps__detail">
                {tr("This route isn't tracked live", "Esta ruta no tiene seguimiento en vivo")}
              </div>
            )}
            <div className="steps__detail">
              {tr("Ride", "Viaja")} {leg.stops}{" "}
              {leg.stops === 1 ? tr("stop", "parada") : tr("stops", "paradas")}
              {tr(", get off at", ", baja en")} <strong>{stopName(leg.alight)}</strong> (
              {atTime(leg.alight.at, leg)})
            </div>
          </li>
        );
      })}
    </ol>
  );
}
