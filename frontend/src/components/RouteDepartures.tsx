import { useState } from "react";

import { alertForDeparture } from "../alerts";
import type { Departure } from "../api";
import { clockTime, destination } from "../format";
import { tr } from "../language";
import { GHOST_WARNING_PCT } from "../tripWarnings";
import { ghostAdvice, GhostTag, notMovingAdvice, useGhosts } from "./GhostTag";
import { RouteBadge } from "./RouteBadge";

const MIN_TRIPS_FOR_MISS_RATE = 5;
const TIMES_SHOWN = 3;
// The server only lists a bus this overdue while it's still on its way.
const OVERDUE_MS = 10 * 60_000;

/** A stop's departures by route and destination, in the order of their next bus. */
export function byRoute(departures: Departure[]): Departure[][] {
  const groups = new Map<string, Departure[]>();
  for (const d of departures) {
    const key = [d.route.route_id, d.direction_id, d.headsign].join("|");
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  return [...groups.values()];
}

const LIVE_LABEL = {
  canceled: tr("Canceled", "Cancelado"),
  tracking: tr("Live", "En vivo"),
  not_tracking: tr("Scheduled", "Previsto"),
  unknown: tr("Scheduled", "Previsto"),
} as const;

/** One route at a stop: its next times, what's wrong with them, and more on request. */
export function RouteDepartures({
  departures,
  stopId,
  serverNow,
  alertsAvailable,
}: {
  departures: Departure[];
  stopId: string;
  serverNow: number;
  alertsAvailable: boolean;
}) {
  const now = useGhosts();
  const [first] = departures;
  const times = departures.slice(0, TIMES_SHOWN).map((d) => {
    const ghost = now.byTrip.get(d.trip_id);
    return {
      d,
      ghost,
      stuck: !ghost && now.notMoving.has(d.trip_id),
      overdue: d.live.status === "tracking" && serverNow - Date.parse(d.scheduled_at) > OVERDUE_MS,
    };
  });
  const trouble = times.find((t) => t.ghost || t.stuck);
  const coming = departures.find(
    (d) => d.live.status !== "canceled" && !now.byTrip.has(d.trip_id),
  )?.history;
  const missed =
    coming && coming.trips_judged >= MIN_TRIPS_FOR_MISS_RATE ? (coming.missed_pct ?? 0) : 0;
  const known = departures.filter((d) => d.history.early && d.history.late);

  return (
    <li className="departure">
      <div className="departure__route">
        <RouteBadge route={first.route} />
        {first.headsign && <strong>{destination(first.headsign)}</strong>}
      </div>
      <ul className="departure__times">
        {times.map(({ d, ghost, stuck, overdue }) => (
          <li
            key={d.trip_id}
            data-off={d.live.status === "canceled" || (!!ghost && ghost !== "late")}
          >
            <b>{clockTime(d.scheduled_at)}</b>
            {ghost ? (
              <GhostTag reason={ghost} />
            ) : stuck ? (
              <strong className="stuck-tag">{tr("Not moving", "No se mueve")}</strong>
            ) : (
              <span className={overdue ? "live live--late" : `live live--${d.live.status}`}>
                {overdue ? tr("Late, still coming", "Tarde, en camino") : LIVE_LABEL[d.live.status]}
              </span>
            )}
          </li>
        ))}
      </ul>
      {trouble && (
        <p
          className={
            trouble.ghost && trouble.ghost !== "late" ? "departure__miss" : "departure__stuck"
          }
        >
          {trouble.ghost ? ghostAdvice(trouble.ghost) : notMovingAdvice()}
        </p>
      )}
      {missed >= GHOST_WARNING_PCT && (
        <p className="departure__miss">
          {Math.round(missed)}
          {tr(
            "% of trips around this time were canceled or never came",
            "% de los viajes a esta hora se cancelaron o no llegaron",
          )}
        </p>
      )}
      {(known.length > 0 || alertsAvailable) && (
        <details className="departure__more">
          <summary>
            {alertsAvailable
              ? tr("Details and alerts", "Detalles y alertas")
              : tr("Details", "Detalles")}
          </summary>
          {known.length > 0 && (
            <ul className="departure__usual">
              {known.map((d) => (
                <li key={d.trip_id}>
                  <b>{clockTime(d.scheduled_at)}</b> {tr("usually comes", "suele llegar")}{" "}
                  {clockTime(d.history.early!)}–{clockTime(d.history.late!)}
                </li>
              ))}
            </ul>
          )}
          {alertsAvailable && <AlertForm departures={departures} stopId={stopId} />}
        </details>
      )}
    </li>
  );
}

type AlertState =
  { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "error"; message: string };

/** Get a notification if the bus around a chosen time has a problem on future days. */
function AlertForm({ departures, stopId }: { departures: Departure[]; stopId: string }) {
  const [state, setState] = useState<AlertState>({ kind: "idle" });
  const [trip, setTrip] = useState(departures[0].trip_id);
  const [days, setDays] = useState<"usual" | "daily" | "oncePerWeek">("usual");
  // The bus chosen may have left since.
  const departure = departures.find((d) => d.trip_id === trip) ?? departures[0];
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
          "Alert saved. See “My alerts” under Saved.",
          "Alerta guardada. Consulta «Mis alertas» en Guardados.",
        )}
      </div>
    );
  }
  return (
    <div className="alert-form">
      <p>
        {tr(
          "Get a notification if this bus is canceled, has no GPS signal or stops moving.",
          "Recibe un aviso si este autobús se cancela, no tiene señal o deja de moverse.",
        )}
      </p>
      <label>
        {tr("Around", "Cerca de las")}
        <select value={departure.trip_id} onChange={(e) => setTrip(e.target.value)}>
          {departures.map((d) => (
            <option key={d.trip_id} value={d.trip_id}>
              {clockTime(d.scheduled_at)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {tr("Days", "Días")}
        <select value={days} onChange={(e) => setDays(e.target.value as typeof days)}>
          <option value="usual">
            {tr("Weekdays or this weekend day", "Lunes a viernes o este día del fin de semana")}
          </option>
          <option value="oncePerWeek">{tr("This day each week", "Este día cada semana")}</option>
          <option value="daily">{tr("Every day", "Todos los días")}</option>
        </select>
      </label>
      <button
        type="button"
        className="big-button"
        onClick={save}
        disabled={state.kind === "saving"}
      >
        {state.kind === "saving" ? tr("Saving…", "Guardando…") : tr("Save alert", "Guardar alerta")}
      </button>
      {state.kind === "error" && (
        <div className="alert-note alert-note--error">{state.message}</div>
      )}
    </div>
  );
}
