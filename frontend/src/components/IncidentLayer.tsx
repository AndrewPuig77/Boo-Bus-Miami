import { useEffect, useState } from "react";
import { divIcon } from "leaflet";
import { Marker, Popup } from "react-leaflet";
import { clockTime, fetchIncidents, type Incident } from "../api";
import { tr } from "../language";

const titles = {
  crash: tr("Crash reported", "Choque reportado"),
  blockage: tr("Roadblock reported", "Bloqueo reportado"),
  congestion: tr("Traffic delay", "Demora por tráfico"),
};
const makeIcon = (blocked: boolean) =>
  divIcon({
    className: "incident-pin" + (blocked ? " incident-blocked" : ""),
    iconSize: [44, 44],
    html: blocked ? "<span>🚧</span>" : "<span>⚠️</span>",
  });
const closure = makeIcon(true),
  warning = makeIcon(false);

const laneText: Record<string, string> = {
  "ROADBLOCK CENTER LANE": tr("Center lane blocked", "Carril central bloqueado"),
  "ROADBLOCK RIGHT LANE": tr("Right lane blocked", "Carril derecho bloqueado"),
  "ROADBLOCK LEFT LANE": tr("Left lane blocked", "Carril izquierdo bloqueado"),
  "NO ROADBLOCK": tr("No blockage reported", "Sin bloqueo reportado"),
  "UNK ROADBLOCK": tr("Blockage unknown", "Se desconoce si hay bloqueo"),
};
export function IncidentLayer({ now, sample }: { now: number; sample?: Incident[] }) {
  const [events, setEvents] = useState<Incident[]>([]);
  useEffect(() => {
    if (sample) return;
    const controller = new AbortController();
    const load = () =>
      fetchIncidents(controller.signal)
        .then(setEvents)
        .catch(() => setEvents([]));
    void load();
    const timer = window.setInterval(load, 90000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [sample]);
  return (
    <>
      {(sample ?? events).map((e) => {
        const age = now - Date.parse(e.reported_at);
        if (!(age >= 0 && age <= 7200000)) return null;
        const title = titles[e.kind];
        const detail =
          laneText[e.detail] || e.detail || tr("Lane status unknown", "Sin datos de carriles");
        return (
          <Marker
            key={[e.lat, e.lon, e.reported_at, e.detail].join("/")}
            position={[e.lat, e.lon]}
            icon={e.blocked ? closure : warning}
            title={title + " · " + detail}
            alt={title + " · " + detail}
          >
            <Popup maxWidth={235}>
              <div className="incident-info">
                <strong>{title}</strong>
                <div>{e.road}</div>
                {e.blocked && <b>{tr("Blockage reported", "Bloqueo reportado")}</b>}
                <div lang={e.detail && !laneText[e.detail] ? "en" : undefined}>{detail}</div>
                <small>
                  {tr("Reported at ", "Reportado a las ")}
                  {clockTime(e.reported_at)}
                </small>
                {sample ? (
                  <small>{tr("Simulated incident", "Incidente simulado")}</small>
                ) : (
                  <a
                    href="https://trafficincidents.flhsmv.gov/SmartWebClient/CadView.aspx"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Florida Highway Patrol ↗
                  </a>
                )}
              </div>
            </Popup>
          </Marker>
        );
      })}
    </>
  );
}
