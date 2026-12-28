import { useEffect, useState } from "react";
import { CircleMarker, Popup } from "react-leaflet";

import { useAlertsAvailable } from "../alerts";
import { fetchDepartures, fetchStops, warnUnlessStopped, type Departures, type Stop } from "../api";
import { clockTime, stopName } from "../format";
import { tr } from "../language";
import { load, save } from "../storage";
import { CLEAR_OF_CONTROLS } from "./popups";
import { byRoute, RouteDepartures } from "./RouteDepartures";
import { SaveStop } from "./SaveStop";

interface Props {
  routeId: string;
  color: string;
  /** Only stops served in this direction; null for both. */
  direction: number | null;
}

/** The selected route's stops; clicking one shows its next buses. */
export function StopLayer({ routeId, color, direction }: Props) {
  const [stops, setStops] = useState<Stop[]>([]);

  useEffect(() => {
    setStops([]);
    const controller = new AbortController();
    fetchStops(routeId, controller.signal).then(setStops).catch(warnUnlessStopped);
    return () => controller.abort();
  }, [routeId]);

  return (
    <>
      {stops
        .filter((s) => direction === null || s.directions.includes(direction))
        .map((s) => (
          <CircleMarker
            key={s.stop_id}
            center={[s.lat, s.lon]}
            radius={4}
            bubblingMouseEvents={false}
            pathOptions={{ color, weight: 2, fillColor: "#ffffff", fillOpacity: 1 }}
          >
            {/* Popup content mounts only while open, so departures load on click. */}
            <Popup {...CLEAR_OF_CONTROLS}>
              <StopDepartures stop={s} routeId={routeId} />
            </Popup>
          </CircleMarker>
        ))}
    </>
  );
}

/** A stop's next buses: on one route, or on every route when routeId is left out. */
export function StopDepartures({
  stop,
  routeId,
}: {
  stop: Pick<Stop, "stop_id" | "name">;
  routeId?: string;
}) {
  const alertsAvailable = useAlertsAvailable();
  const [data, setData] = useState<Departures | null>(null);
  const [offline, setOffline] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const key = "departures:" + stop.stop_id + ":" + (routeId ?? "");
    setData(null);
    setFailed(false);
    const refresh = async () => {
      try {
        const result = await fetchDepartures(stop.stop_id, routeId, controller.signal);
        if (controller.signal.aborted) return;
        setFailed(false);
        setOffline(false);
        setData(result);
        // Save only scheduled times, never claim a cached vehicle is still tracking.
        save(key, {
          ...result,
          departures: result.departures.map((d) => ({
            ...d,
            live: { status: "unknown", vehicle_id: null, gps_ts: null },
          })),
        });
      } catch {
        if (controller.signal.aborted) return;
        const saved = load<Departures | null>(key, null);
        const upcoming = saved?.departures.filter((d) => Date.parse(d.scheduled_at) > Date.now());
        const usable = saved && upcoming?.length ? { ...saved, departures: upcoming } : null;
        setData(usable);
        setOffline(!!usable);
        setFailed(!usable);
      }
    };
    void refresh();
    const timer = setInterval(refresh, 60000);
    window.addEventListener("online", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", refresh);
      controller.abort();
    };
  }, [stop.stop_id, routeId]);

  return (
    <div className="stop-popup">
      <div className="bus-popup__title">{stopName(stop)}</div>
      <SaveStop stop={stop} />
      {offline && data && (
        <p role="status">
          {tr("Saved schedule ·", "Horario guardado ·")} {clockTime(data.server_time)}
        </p>
      )}
      {failed && (
        <p className="today__meta">
          {tr("Couldn't load departures.", "No se pudieron cargar las salidas.")}
        </p>
      )}
      {!data && !failed && <p className="today__meta">{tr("Loading…", "Cargando…")}</p>}
      {data && data.departures.length === 0 && (
        <p className="today__meta">
          {tr(
            "No buses scheduled here in the next 90 minutes.",
            "No hay salidas en los próximos 90 minutos.",
          )}
        </p>
      )}
      {data && data.departures.length > 0 && (
        <ul className="departures">
          {byRoute(data.departures).map((departures) => (
            <RouteDepartures
              key={
                departures[0].route.route_id + departures[0].headsign + departures[0].direction_id
              }
              departures={departures}
              stopId={stop.stop_id}
              serverNow={Date.parse(data.server_time)}
              alertsAvailable={alertsAvailable && !offline}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
