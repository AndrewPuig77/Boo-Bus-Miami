import { useEffect, useState } from "react";
import { CircleMarker, Popup } from "react-leaflet";

import { alertForDeparture, useAlertsAvailable } from "../alerts";
import {
  fetchDepartures,
  fetchStops,
  warnUnlessStopped,
  type Departure,
  type Departures,
  type Stop,
} from "../api";
import { clockTime, destination, stopName } from "../format";
import { tr } from "../language";
import { load, save } from "../storage";
import { ghostAdvice, GhostTag, notMovingAdvice, useGhosts } from "./GhostTag";
import { CLEAR_OF_CONTROLS } from "./popups";
import { RouteBadge } from "./RouteBadge";
import { SaveStop } from "./SaveStop";

const MIN_TRIPS_FOR_MISS_RATE = 5;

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
          {data.departures.map((d) => (
            <DepartureRow
              key={d.trip_id}
              departure={d}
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

const LIVE_LABEL = {
  canceled: tr("Canceled", "Cancelado"),
  tracking: tr("Tracking live", "En vivo"),
  not_tracking: tr("No GPS signal yet", "Aún sin señal GPS"),
  unknown: tr("Live data unavailable", "Sin datos en vivo"),
} as const;

interface RowProps {
  departure: Departure;
  stopId: string;
  serverNow: number;
  alertsAvailable: boolean;
}

// The server only lists a bus this overdue while it's still on its way.
const OVERDUE_MS = 10 * 60_000;

function DepartureRow({ departure: d, stopId, serverNow, alertsAvailable }: RowProps) {
  const h = d.history;
  // Its GPS can still be on, so this outranks "Tracking live" and how it usually does.
  const now = useGhosts();
  const ghost = now.byTrip.get(d.trip_id);
  const overdue =
    d.live.status === "tracking" && serverNow - Date.parse(d.scheduled_at) > OVERDUE_MS;
  const stuck = !ghost && now.notMoving.has(d.trip_id);
  return (
    <li
      className={`departure ${ghost === "late" ? "departure--late" : ghost ? "departure--ghost" : d.live.status === "canceled" ? "departure--canceled" : ""}`}
    >
      <div className="departure__line">
        <RouteBadge route={d.route} />
        <span className="departure__time">{clockTime(d.scheduled_at)}</span>
        {ghost ? (
          <GhostTag reason={ghost} />
        ) : stuck ? (
          <strong className="stuck-tag">{tr("Not moving", "No se mueve")}</strong>
        ) : (
          <span className={overdue ? "live live--late" : `live live--${d.live.status}`}>
            {overdue ? tr("Late, still coming", "Tarde, en camino") : LIVE_LABEL[d.live.status]}
          </span>
        )}
      </div>
      {d.headsign && <div className="departure__headsign">{destination(d.headsign)}</div>}
      {ghost ? (
        <p className="departure__ghost">{ghostAdvice(ghost)}</p>
      ) : stuck ? (
        <p className="departure__stuck">{notMovingAdvice()}</p>
      ) : (
        <div className="departure__history">
          {h.early && h.late ? (
            <>
              {tr("Usually arrives", "Llegada habitual")}{" "}
              <strong>
                {clockTime(h.early)}–{clockTime(h.late)}
              </strong>
            </>
          ) : (
            tr("Not enough history for a range yet", "Aún no hay suficientes datos")
          )}
          {h.trips_judged >= MIN_TRIPS_FOR_MISS_RATE &&
            h.missed_pct != null &&
            h.missed_pct > 0 && (
              <span className="departure__miss">
                {" "}
                · {Math.round(h.missed_pct)}
                {tr(
                  "% of trips at this time were canceled or never came",
                  "% de los viajes a esta hora se cancelaron o no llegaron",
                )}
              </span>
            )}
        </div>
      )}
      {alertsAvailable && <AlertButton departure={d} stopId={stopId} />}
    </li>
  );
}

type AlertState =
  { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "error"; message: string };

/** One tap: get a notification if this bus is canceled or isn't tracking on future days. */
function AlertButton({ departure, stopId }: { departure: Departure; stopId: string }) {
  const [state, setState] = useState<AlertState>({ kind: "idle" });

  const [days, setDays] = useState<"usual" | "daily" | "oncePerWeek">("usual");
  const save = () => {
    setState({ kind: "saving" });
    alertForDeparture(departure, stopId, days)
      .then(() => setState({ kind: "saved" }))
      .catch((e: unknown) =>
        setState({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
      );
  };

  if (state.kind === "saved") {
    return (
      <div className="alert-note">
        {tr(
          'Alert saved. See "My alerts" in the panel.',
          "Alerta guardada. Consulta «Mis alertas» en el panel.",
        )}
      </div>
    );
  }
  return (
    <details className="alert-options">
      <summary>{tr("Alert me about this bus", "Avisarme sobre este autobús")}</summary>
      <p>
        {tr(
          "Notify me if a bus within 15 minutes of this time is canceled, has no GPS signal or stops moving.",
          "Avisarme si un autobús 15 minutos antes o después de esta hora se cancela, no tiene señal o deja de moverse.",
        )}
      </p>
      <select
        aria-label={tr("Alert days", "Días de alerta")}
        value={days}
        onChange={(e) => setDays(e.target.value as typeof days)}
      >
        <option value="usual">
          {tr("Weekdays or this weekend day", "Lunes a viernes o este día del fin de semana")}
        </option>
        <option value="oncePerWeek">{tr("This day each week", "Este día cada semana")}</option>
        <option value="daily">{tr("Every day", "Todos los días")}</option>
      </select>
      <button
        type="button"
        className="link-button"
        onClick={save}
        disabled={state.kind === "saving"}
      >
        {state.kind === "saving" ? tr("Saving…", "Guardando…") : tr("Save alert", "Guardar alerta")}
      </button>
      {state.kind === "error" && (
        <div className="alert-note alert-note--error">{state.message}</div>
      )}
    </details>
  );
}
