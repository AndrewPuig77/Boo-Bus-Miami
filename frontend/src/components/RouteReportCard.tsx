import { useEffect, useState } from "react";

import { fetchRouteReport, type RouteReport } from "../api";
import { delayText } from "../format";
import { tr } from "../language";
import { extremes, verdict } from "../reportSummary";
import { GradeBadge } from "./GradeBadge";
import { HourChart, hourName } from "./HourChart";

function pct(value: number | null | undefined): string {
  return value == null ? "–" : `${Math.round(value)}%`;
}

const verdictText = {
  unknown: tr("Not enough trips checked yet", "Aún faltan viajes por verificar"),
  misses: tr("Often doesn't show up", "A menudo no llega"),
  good: tr("You can usually count on it", "Casi siempre puedes contar con él"),
  mixed: tr("Shows up, but sometimes not on time", "Llega, pero a veces no es puntual"),
  late: tr("Shows up, but often not on time", "Llega, pero a menudo no es puntual"),
};

/** The selected route's report card: can I count on it? The rest is one tap away. */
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

  const kind = verdict(report);
  if (kind === "unknown") {
    return (
      <div className="report">
        <p className="report__head">
          <GradeBadge grade={null} size="large" />
          <strong>{verdictText.unknown}</strong>
        </p>
        <p className="today__meta">
          {tr("Trips checked so far:", "Viajes verificados hasta ahora:")}{" "}
          {report.judged.toLocaleString()}
        </p>
      </div>
    );
  }
  const worst = extremes(report.by_hour)?.worst;
  return (
    <div className="report">
      <p className="report__head">
        <GradeBadge grade={report.grade} size="large" />
        <strong>{verdictText[kind]}</strong>
      </p>
      <dl className="report__facts">
        <div>
          <dt>{tr("Showed up", "Llegó")}</dt>
          <dd>
            <b>{Math.round(report.showed_up_pct!)}</b> {tr("of 100 trips", "de 100 viajes")}
          </dd>
        </div>
        <div>
          <dt>{tr("On time", "A tiempo")}</dt>
          <dd>
            <b>{Math.round(report.on_time_pct!)}</b> {tr("of 100 stops", "de 100 paradas")}
          </dd>
        </div>
        {worst && (
          <div>
            <dt>{tr("Least on time", "Menos puntual")}</dt>
            <dd>
              {tr("around", worst.hour % 12 === 1 ? "cerca de la" : "cerca de las")}{" "}
              <b>{hourName(worst.hour)}</b>
            </dd>
          </div>
        )}
      </dl>
      <details className="report__more">
        <summary>{tr("More numbers", "Más datos")}</summary>
        <p>
          {report.judged.toLocaleString()} {tr("trips over", "viajes en")} {report.days}{" "}
          {tr("day", "día")}
          {report.days === 1 ? "" : "s"}
        </p>
        <p>
          {tr("Typical delay:", "Retraso habitual:")}{" "}
          {report.typical_delay_s == null ? "–" : delayText(report.typical_delay_s)}
        </p>
        <p>
          {tr("Canceled", "Cancelados")} {pct(report.canceled_pct)},{" "}
          {tr("never came", "no llegaron")} {pct(report.ghost_pct)}
        </p>
        <HourChart hours={report.by_hour} />
      </details>
    </div>
  );
}
