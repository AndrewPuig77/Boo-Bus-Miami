import { useEffect, useState } from "react";

import { fetchToday, type TodaySummary } from "../api";
import { routeLabel, tidyName } from "../format";
import { tr } from "../language";
import { RouteBadge } from "./RouteBadge";

const REFRESH_MS = 5 * 60 * 1000; // the detection job runs every 5 minutes

interface Props {
  onSelectRoute: (routeId: string) => void;
}

function pct(part: number, whole: number): string {
  return whole ? `${Math.round((100 * part) / whole)}%` : "–";
}

function dayLabel(isoDate: string): string {
  // Noon avoids the date shifting across time zones.
  return new Date(`${isoDate}T12:00:00`).toLocaleDateString(document.documentElement.lang, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** How buses actually did on the latest service day, from the detection job. */
export function TodayCard({ onSelectRoute }: Props) {
  const [today, setToday] = useState<TodaySummary | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      fetchToday(controller.signal)
        .then((t) => {
          setToday(t);
          setFailed(false);
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException) return; // aborted on unmount
          console.warn(err);
          setFailed(true);
        });
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, []);

  if (!today && failed) {
    return (
      <p className="note note--error">
        {tr(
          "Couldn't load results. Retrying in a few minutes.",
          "No se pudieron cargar los resultados. Se reintentará en unos minutos.",
        )}
      </p>
    );
  }
  if (!today)
    return <p className="today__empty">{tr("Loading results…", "Cargando resultados…")}</p>;
  if (!today.service_date || !today.trips) {
    return (
      <p className="today__empty">
        {tr(
          "Reliability results appear once trips have finished and been checked.",
          "Los resultados aparecerán cuando se verifiquen los viajes terminados.",
        )}
      </p>
    );
  }

  const t = today.trips;
  const judged = t.completed + t.partial + t.canceled + t.ghost;
  const ran = t.completed + t.partial;

  return (
    <div className="today">
      <p className="today__meta">
        {dayLabel(today.service_date)} · {judged.toLocaleString()}{" "}
        {tr("finished trips checked", "viajes terminados y verificados")}
      </p>
      <dl className="stats">
        <div>
          <dt>{tr("Showed up", "Llegaron")}</dt>
          <dd>{pct(ran, judged)}</dd>
        </div>
        <div className="stats--bad">
          <dt
            title={tr(
              "Scheduled, never canceled, never seen running",
              "Programado, sin cancelación y nunca visto en su ruta",
            )}
          >
            {tr("Never came", "No llegaron")}
          </dt>
          <dd>{pct(t.ghost, judged)}</dd>
        </div>
        <div>
          <dt>{tr("Canceled", "Cancelado")}</dt>
          <dd>{pct(t.canceled, judged)}</dd>
        </div>
        <div>
          <dt
            title={tr(
              "Stops reached between 1 minute early and 5 minutes late",
              "Paradas entre 1 min antes y 5 min después",
            )}
          >
            {tr("On time", "A tiempo")}
          </dt>
          <dd>{today.on_time_pct == null ? "–" : `${Math.round(today.on_time_pct)}%`}</dd>
        </div>
      </dl>
      <p className="today__help">
        <strong>{tr("Never came", "«No llegaron»")}</strong>{" "}
        {tr(
          "means a trip that wasn't canceled, but we never saw its bus running the route. A GPS failure can also cause this.",
          "incluye viajes que no se cancelaron, pero cuyo autobús nunca vimos recorrer la ruta. Puede que haya fallado el GPS.",
        )}{" "}
        {tr(
          "On the map, a yellow caution sign marks a bus 30 minutes late or more. A red ✕ marks one that hasn't moved in 30 minutes, or had a problem and may not come.",
          "En el mapa, una señal amarilla de precaución indica un autobús con 30 minutos o más de retraso. Una ✕ roja indica uno que lleva 30 minutos sin moverse, o que tuvo un problema y podría no pasar.",
        )}{" "}
        <strong>{tr("On time:", "A tiempo:")}</strong>{" "}
        {tr("from 1 min early to 5 min late.", "entre 1 min antes y 5 min después.")}
      </p>
      {today.bunching_events ? (
        <p className="today__meta">
          {today.bunching_events.toLocaleString()}{" "}
          {tr(
            "times two buses bunched together, so riders waited longer and then two came at once",
            "veces llegaron dos autobuses juntos tras una espera más larga",
          )}
        </p>
      ) : null}

      {today.worst_routes && today.worst_routes.length > 0 && (
        <>
          <span className="field__label">
            {tr("Routes that missed the most trips", "Rutas con más viajes perdidos")}
          </span>
          <ul className="ranking">
            {today.worst_routes.map((r) => (
              <li key={r.route_id}>
                <button type="button" onClick={() => onSelectRoute(r.route_id)}>
                  <RouteBadge route={r} />
                  <span className="ranking__name">
                    {r.long_name ? tidyName(r.long_name) : routeLabel(r)}
                  </span>
                  <span className="ranking__value">
                    {r.ghost + r.canceled} {tr("of", "de")} {r.trips} {tr("missed", "perdidos")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
