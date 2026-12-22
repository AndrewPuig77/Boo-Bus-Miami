import { tr } from "../language";
import { useEffect, useState } from "react";

import { formatAge } from "../freshness";
import type { Connection } from "../useLiveVehicles";
import type { LegendItem } from "./Panel";
import type { ServiceStatus } from "../useServiceStatus";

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
  serverNow: number;
  shown: number;
  /** What the bus colors mean, shown under the status so first-time visitors can read the map. */
  legend: LegendItem[];
  /** A bus marked with a red ✕ is on the map. */
  problems: boolean;
}

export function StatusBar({ service, connection, serverNow, shown, legend, problems }: Props) {
  const { status, unreachable, mode } = service;
  const lastOk = status?.feeds[POSITIONS_FEED]?.last_ok;
  const parsed = lastOk ? Date.parse(lastOk) : NaN;
  const feedAgeS = Number.isNaN(parsed) ? null : (serverNow - parsed) / 1000;
  const online = useOnline();
  const healthy = online && !unreachable && connection === "live" && mode === "live";

  let message: string;
  if (!online)
    message = shown
      ? tr("No signal · showing the last buses loaded", "Sin señal · últimas posiciones")
      : tr("No signal", "Sin señal");
  else if (unreachable) message = tr("Can't reach the server", "Servidor no disponible");
  else if (connection === "connecting") message = tr("Connecting…", "Conectando…");
  else if (connection === "reconnecting")
    message = tr("Connection lost, reconnecting…", "Reconectando…");
  else if (feedAgeS === null)
    message = tr("Waiting for the first live update", "Esperando datos en vivo");
  else if (!healthy)
    message = tr("Live data delayed: last update ", "Datos atrasados · ") + formatAge(feedAgeS);
  else message = tr("Live · updated ", "En vivo · ") + formatAge(feedAgeS);

  return (
    <div className={`status-bar ${healthy ? "" : "status-bar--warn"}`}>
      <div className="status-bar__row" role="status">
        <span className={`pulse ${healthy ? "" : "pulse--off"}`} aria-hidden />
        <span>{message}</span>
      </div>
      {shown > 0 && (
        <ul className="status-bar__key" aria-label={tr("Bus colors", "Colores de los autobuses")}>
          {legend
            .filter((item) => item.count > 0)
            .map((item) => (
              <li key={item.key}>
                <span className="dot" style={{ background: item.color }} aria-hidden />
                {item.short}
              </li>
            ))}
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
