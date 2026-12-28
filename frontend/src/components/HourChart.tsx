import type { RouteReport } from "../api";
import { tr } from "../language";
import { dayHours, extremes } from "../reportSummary";

const LABELED = [6, 14, 22];
const EXTRA_LABELS = [10, 18];

/** 14 → "2 PM" */
export const hourName = (hour: number) =>
  new Date(2000, 0, 1, hour).toLocaleTimeString(tr("en-US", "es-US"), { hour: "numeric" });

/** How often a route is on time through the day, with the best and worst hours marked. */
export function HourChart({ hours }: { hours: RouteReport["by_hour"] }) {
  const day = dayHours(hours);
  if (day.length < 2) return null;
  const ends = extremes(hours);
  const top = Math.max(...day.map((h) => h.on_time_pct), 1);
  return (
    <figure className="hours">
      <figcaption className="field__label">
        {tr("On time by hour", "Puntualidad por hora")}
      </figcaption>
      <ul className="hours__bars">
        {day.map((h) => {
          const marked = h.hour === ends?.best.hour || h.hour === ends?.worst.hour;
          const percent = `${Math.round(h.on_time_pct)}%`;
          return (
            <li
              key={h.hour}
              title={`${hourName(h.hour)}: ${percent} ${tr("on time", "a tiempo")}, ${h.judged} ${tr("trips", "viajes")}`}
            >
              <span className="visually-hidden">
                {hourName(h.hour)}: {percent}
              </span>
              <span
                className="hours__bar"
                data-marked={marked}
                style={{ height: `${Math.max((100 * h.on_time_pct) / top, 2)}%` }}
                aria-hidden
              >
                {marked && <b>{percent}</b>}
              </span>
              {[...LABELED, ...EXTRA_LABELS].includes(h.hour) && (
                <small data-extra={EXTRA_LABELS.includes(h.hour)} aria-hidden>
                  {hourName(h.hour)}
                </small>
              )}
            </li>
          );
        })}
      </ul>
    </figure>
  );
}
