import { tr } from "../language";
import { useEffect, useState } from "react";

import { fetchRouteReport, type RouteReport } from "../api";
import { delayText } from "../format";
import { GradeBadge } from "./GradeBadge";

function pct(value: number | null | undefined): string {
  return value == null ? "–" : `${Math.round(value)}%`;
}

/** The selected route's report card: grade, rates, and on-time by day. */
export function RouteReportCard({ routeId }: { routeId: string }) {
  const [report, setReport] = useState<RouteReport | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setReport(null);
    setFailed(false);
    const controller = new AbortController();
    fetchRouteReport(routeId, controller.signal)
      .then(setReport)
      .catch((err: unknown) => {
        if (err instanceof DOMException) return; // aborted: the route changed
        console.warn(err);
        setFailed(true);
      });
    return () => controller.abort();
  }, [routeId]);

  if (failed) {
    return (
      <p className="note note--error">
        {tr(
          "Couldn't load this route's report card.",
          "No se pudo cargar el informe de esta ruta.",
        )}
      </p>
    );
  }
  if (!report)
    return <p className="today__empty">{tr("Loading report card…", "Cargando informe…")}</p>;
  if (!report.judged) {
    return (
      <p className="today__empty">
        {tr(
          "No finished trips checked on this route yet.",
          "Aún no se han verificado viajes en esta ruta.",
        )}
      </p>
    );
  }

  return (
    <div className="report">
      <div className="report__head">
        <GradeBadge grade={report.grade} size="large" />
        <p className="today__meta">
          {report.judged.toLocaleString()} {tr("trips over", "viajes en")} {report.days}{" "}
          {tr("day", "día")}
          {report.days === 1 ? "" : "s"}
          <br />
          {tr("Typical delay:", "Retraso habitual:")}{" "}
          {report.typical_delay_s == null ? "–" : delayText(report.typical_delay_s)}
        </p>
      </div>
      <dl className="stats">
        <div>
          <dt>{tr("Showed up", "Llegaron")}</dt>
          <dd>{pct(report.showed_up_pct)}</dd>
        </div>
        <div className="stats--bad">
          <dt>{tr("Never came", "No llegaron")}</dt>
          <dd>{pct(report.ghost_pct)}</dd>
        </div>
        <div>
          <dt>{tr("Canceled", "Cancelado")}</dt>
          <dd>{pct(report.canceled_pct)}</dd>
        </div>
        <div>
          <dt>{tr("On time", "A tiempo")}</dt>
          <dd>{pct(report.on_time_pct)}</dd>
        </div>
      </dl>
      {report.bunching_per_100_trips != null && report.bunching_per_100_trips > 0 && (
        <p className="today__meta">
          {tr("Buses bunched together", "Autobuses agrupados")}{" "}
          {Math.round(report.bunching_per_100_trips)}{" "}
          {tr("times per 100 trips", "veces por cada 100 viajes")}
        </p>
      )}
      {report.by_hour.length > 1 && (
        <>
          <span className="field__label">{tr("On time by hour", "Puntualidad por hora")}</span>
          <div
            className="bars"
            role="img"
            aria-label={tr(
              "Share of stops reached on time, by hour",
              "Porcentaje de paradas a tiempo por hora",
            )}
          >
            {report.by_hour.map((h) => (
              <div
                key={h.hour}
                className="bars__bar"
                title={`${h.hour}:00 · ${pct(h.on_time_pct)} ${tr("on time", "a tiempo")} · ${h.judged} ${tr("trips", "viajes")}`}
              >
                <span style={{ height: `${Math.max(h.on_time_pct ?? 0, 2)}%` }} />
                <small>{h.hour}</small>
              </div>
            ))}
          </div>
        </>
      )}
      {report.grade == null && (
        <p className="today__meta">
          {tr(
            "A grade needs at least 20 checked trips.",
            "Se necesitan 20 viajes verificados para calificar.",
          )}
        </p>
      )}
    </div>
  );
}
