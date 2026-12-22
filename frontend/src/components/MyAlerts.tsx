import { tr } from "../language";
import { useState } from "react";

import { deleteAlert, describeDays, useAlertsAvailable, useSavedAlerts } from "../alerts";
import { RouteBadge } from "./RouteBadge";

function twelveHour(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** This browser's commute alerts, with a way to remove each. */
export function MyAlerts() {
  const available = useAlertsAvailable();
  const alerts = useSavedAlerts(available);
  const [error, setError] = useState<string | null>(null);

  if (!available) return null;
  return (
    <details className="section">
      <summary className="section__title">
        {tr("My alerts (", "Mis alertas (")}
        {alerts.length})
      </summary>
      {alerts.length === 0 ? (
        <p className="today__empty">
          {tr(
            "Pick a route, click your stop, then \"Alert me\" on your bus. You'll get a notification if it's canceled, no bus is tracking it or it stops moving.",
            "Elige una ruta, toca tu parada y selecciona «Avisarme». Recibirás un aviso si se cancela el viaje, no se detecta el autobús o deja de moverse.",
          )}
        </p>
      ) : (
        <ul className="ranking">
          {alerts.map((a) => (
            <li key={a.id} className="saved-alert">
              <RouteBadge route={a} />
              <span className="ranking__name">
                {a.stop_name ?? a.stop_id}
                <small>
                  {describeDays(a.weekdays)} · {twelveHour(a.window_start)}–
                  {twelveHour(a.window_end)}
                </small>
              </span>
              <button
                type="button"
                className="link-button"
                aria-label={tr("Delete alert", "Eliminar alerta")}
                onClick={() =>
                  deleteAlert(a.id).catch((e: unknown) =>
                    setError(e instanceof Error ? e.message : String(e)),
                  )
                }
              >
                {tr("Remove", "Eliminar")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="alert-note alert-note--error">{error}</p>}
    </details>
  );
}
