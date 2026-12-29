import { useEffect, useState } from "react";

import { tr } from "../language";
import { lastUpdate } from "../lastUpdate";
import type { LegendItem } from "../legend";
import type { Connection } from "../useLiveVehicles";
import type { ServiceStatus } from "../useServiceStatus";
import { Age } from "./Age";
import { Caution } from "./Caution";

const POSITIONS_FEED = "gtfs-rt-vehicle-positions";

/** Whether the phone says it has a connection. */
function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

interface Props {
  service: ServiceStatus;
  connection: Connection;
  clockOffsetMs: number;
  /** When the newest bus positions received were fetched. */
  fetchedAt: number | null;
  shown: number;
  /** What the bus colors mean, shown under the status so first-time visitors can read the map. */
  legend: LegendItem[];
  /** A bus marked with a red ✕ is on the map. */
  problems: boolean;
  /** A bus with the caution sign, 30 minutes late or more, is on the map. */
  veryLate: boolean;
}

export function StatusBar({
  service,
  connection,
  clockOffsetMs,
  fetchedAt,
  shown,
  legend,
  problems,
  veryLate,
}: Props) {
  const { status, unreachable, mode } = service;
  const updated = lastUpdate(status?.feeds[POSITIONS_FEED]?.last_ok, fetchedAt);
  const online = useOnline();
  const updating = connection === "updating" || service.old;
  const healthy = online && !unreachable && !updating && connection === "live" && mode === "live";

  let message: string;
  // Before the time: screen readers skip both, since the time changes every second.
  let beforeAge = "";
  if (!online)
    message = shown
      ? tr("No signal · showing the last buses loaded", "Sin señal · últimas posiciones")
      : tr("No signal", "Sin señal");
  else if (unreachable) message = tr("Can't reach the server", "Servidor no disponible");
  else if (connection === "connecting") message = tr("Connecting…", "Conectando…");
  else if (connection === "reconnecting")
    message = tr("Connection lost, reconnecting…", "Reconectando…");
  else if (updating) message = tr("Updating…", "Actualizando…");
  else if (updated === null)
    message = tr("Waiting for the first live update", "Esperando datos en vivo");
  else {
    message = healthy ? tr("Live", "En vivo") : tr("Live data delayed", "Datos atrasados");
    beforeAge = healthy ? tr(" · updated ", " · ") : tr(": last update ", " · ");
  }

  return (
    <div className={`status-bar ${healthy ? "" : "status-bar--warn"}`}>
      <div className="status-bar__row" role="status">
        <span className={`pulse ${healthy ? "" : "pulse--off"}`} aria-hidden />
        <span>
          {message}
          {beforeAge && updated !== null && (
            <>
              <span aria-hidden>{beforeAge}</span>
              <Age since={updated} clockOffsetMs={clockOffsetMs} />
            </>
          )}
        </span>
      </div>
      {shown > 0 && (
        <ul className="status-bar__key" aria-label={tr("Bus colors", "Colores de los autobuses")}>
          {legend
            .filter((item) => item.count > 0)
            .map((item) => (
              <li key={item.key}>
                <span
                  className="dot"
                  data-shape={item.shape}
                  style={{ background: item.color }}
                  aria-hidden
                />
                {item.short}
              </li>
            ))}
          {veryLate && (
            <li>
              <Caution size={14} />
              {tr("30+ late", "30+ min tarde")}
            </li>
          )}
          {problems && (
            <li>
              <span className="key-cross" aria-hidden>
                ✕
              </span>
              {tr("Bus problem", "Problema")}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
