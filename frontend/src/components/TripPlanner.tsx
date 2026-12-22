import { ghostReason } from "../ghostReason";
import { useState, useRef, useLayoutEffect } from "react";
import { tr } from "../language";
import { Shortcuts } from "./Commuter";
import {
  clockTime,
  routeLabel,
  delayText,
  destination,
  tidyName,
  type PlanNote,
  type PlanOption,
  type RideLeg,
} from "../api";
import type { Planner } from "../usePlanner";
import { GradeBadge } from "./GradeBadge";
import { PlaceField } from "./PlaceField";
import {
  ScoreDetails,
  RideIcon,
  TripSummary,
  AccessChoices,
  TripControls,
  WalkReview,
  atTime,
} from "./TripChoice";
import { journeyKey, timing, liveDelay, recommendation } from "../ranking";
import type { LatLon } from "../api";

interface Props {
  planner: Planner;
  onFollow: () => void;
  /** Show the chosen trip on the map (minimizes the panel on phones). */
  onShowOnMap: () => void;
}

// A route that misses at least this share of its trips gets a warning.
const GHOST_WARNING_PCT = 10;
const LATE_WARNING_S = 5 * 60;

export function minutes(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim();
}

/** Which way the ride goes. Rail headsigns are service notes, so trains use their last stop. */
function toward(leg: RideLeg): string {
  if (leg.route_type !== 3 && leg.last_stop) {
    return tidyName(leg.last_stop.replace(/\s+RAIL\s+(NORTH|SOUTH)BOUND$/i, ""));
  }
  return leg.headsign ? destination(leg.headsign) : leg.last_stop ? tidyName(leg.last_stop) : "";
}

function stopName(s: { name: string | null; stop_id: string }): string {
  return s.name ? tidyName(s.name) : tr("Stop ", "Parada ") + s.stop_id;
}

const NOTES: Record<PlanNote, string> = {
  walk: "",
  no_stops_near_start: tr(
    "There are no bus stops within a 12-minute walk of where you're starting.",
    "No hay paradas a 12 minutos a pie de tu origen.",
  ),
  no_stops_near_end: tr(
    "There are no bus stops within a 12-minute walk of where you're going.",
    "No hay paradas a 12 minutos a pie de tu destino.",
  ),
  no_buses: tr(
    "No buses can get you there in the next 90 minutes. Try again later.",
    "No hay conexión en los próximos 90 minutos. Inténtalo más tarde.",
  ),
  no_schedule: tr("There's no bus schedule for today.", "No hay horario para hoy."),
};

type Alert = { tone: "good" | "warn"; text: string };

/** What a rider should know before trusting this trip: live state and the route's record. */
function alerts(option: PlanOption): Alert[] {
  const out: Alert[] = [];
  const rides = option.legs.filter((l): l is RideLeg => l.type === "bus");
  const first = rides[0];
  if (first?.live.status === "tracking" && first.live.delay_s === null) {
    out.push({
      tone: "good",
      text: tr("Live tracking available", "Seguimiento en vivo disponible"),
    });
  } else if (first?.live.status === "not_tracking") {
    out.push({
      tone: "warn",
      text: tr(
        `No ${modeWord(first)} is on the road for this trip yet`,
        "Aún no se detecta este viaje",
      ),
    });
  }
  for (const r of rides) {
    const label = r.route.short_name ?? r.route.route_id;
    const ghost = r.record?.ghost_pct;
    if (ghost != null && ghost >= GHOST_WARNING_PCT) {
      out.push({
        tone: "warn",
        text: tr(
          `${label} often doesn't show up (${Math.round(ghost)}% of trips)`,
          `${label} no llegó en el ${Math.round(ghost)}% de los viajes`,
        ),
      });
    }
    const running = r.live.route_running_late_s;
    if (r.live.delay_s == null && running != null && running > LATE_WARNING_S) {
      out.push({
        tone: "warn",
        text: label + tr(" is running about ", " · ") + delayText(running),
      });
    }
  }
  return out.slice(0, 3);
}

function modeWord(leg: RideLeg): string {
  return leg.route_type === 3 ? tr("bus", "autobús") : tr("train", "tren");
}

function Steps({
  option,
  from,
  to,
  night,
}: {
  option: PlanOption;
  from: LatLon;
  to: LatLon;
  night: boolean;
}) {
  const legs = option.legs;
  return (
    <ol className="steps">
      {legs.map((leg, i) => {
        if (leg.type === "walk") {
          const previous = legs[i - 1];
          if (!leg.duration_s && !leg.to) return null;
          if (!leg.duration_s && leg.to) {
            return (
              <li key={i} className="steps__item steps__item--walk">
                {tr("Stay at", "Quédate en")} {stopName(leg.to)}
              </li>
            );
          }
          return (
            <li key={i} className="steps__item steps__item--walk">
              {tr("Walk", "Camina")} {minutes(leg.duration_s)} {tr("to", "hasta")}{" "}
              {leg.to ? <strong>{stopName(leg.to)}</strong> : tr("your destination", "tu destino")}
              <WalkReview
                from={previous?.type === "bus" ? previous.alight : from}
                to={leg.to ?? to}
                night={night}
              />
              {!leg.to && (
                <span className="steps__time">
                  {" "}
                  {tr("· arrive", "· llegada")}{" "}
                  {clockTime(new Date(timing(option).arrive).toISOString())}
                </span>
              )}
            </li>
          );
        }
        const record = leg.record;
        return (
          <li key={i} className="steps__item steps__item--ride">
            <div className="steps__ride">
              <RideIcon leg={leg} />
              <span>
                {tr("toward", "hacia")} <strong>{toward(leg)}</strong>
              </span>
              {record && <GradeBadge grade={record.grade} />}
            </div>
            <div>
              {tr("Get on at", "Sube a las")} {atTime(leg.board.at, leg)}
              {liveDelay(leg) != null && leg.live.delay_s !== null && (
                <span className="steps__live">
                  {" "}
                  {tr("· now", "· ahora")} {delayText(leg.live.delay_s)}
                </span>
              )}
            </div>
            {leg.live.status === "untracked" && (
              <div className="steps__detail">
                {tr("This route isn't tracked live", "Esta ruta no tiene seguimiento en vivo")}
              </div>
            )}
            <div className="steps__detail">
              {tr("Ride", "Viaja")} {leg.stops}{" "}
              {leg.stops === 1 ? tr("stop", "parada") : tr("stops", "paradas")}
              {tr(", get off at", ", baja en")} <strong>{stopName(leg.alight)}</strong> (
              {atTime(leg.alight.at, leg)})
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** "Where to?": trips from here (or anywhere) to a place, best first, as steps in order. */
export function TripPlanner({ planner, onShowOnMap, onFollow }: Props) {
  const { from, setFrom, to, setTo, setPicking, state, selected, setSelected, refresh } = planner;
  const [expanded, setExpanded] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const visible = useRef<string | null>(null);
  const [position, setPosition] = useState(0);
  const choices = state.status === "done" ? state.plan.options : null;
  function goTo(index: number) {
    const root = list.current;
    const card = root?.children[index] as HTMLElement | undefined;
    if (!root || !card) return;
    root.scrollLeft = card.offsetLeft;
    visible.current = card.dataset.key ?? null;
    setPosition(index);
  }
  useLayoutEffect(() => {
    if (!choices?.length) {
      visible.current = null;
      setPosition(0);
      setExpanded(null);
      return;
    }
    const index = choices.findIndex((o) => journeyKey(o) === visible.current);
    goTo(Math.max(0, index));
    if (!choices.some((o) => journeyKey(o) === expanded)) setExpanded(null);
  }, [choices]);
  const filtered =
    state.status === "done" &&
    state.plan.note !== "no_schedule" &&
    (planner.preferences.accessible || planner.preferences.transit !== "all");
  const best =
    state.status === "done"
      ? recommendation(state.plan.options, planner.preferences.night)
      : undefined;

  return (
    <section className="planner" aria-label={tr("Plan a trip", "Planear viaje")}>
      <PlaceField
        label={tr("From", "Origen")}
        placeholder={tr("Starting address or place", "Lugar o dirección de origen")}
        value={from}
        onChange={(e) => setFrom(e ?? { kind: "me" })}
        allowMe
        onPickOnMap={() => setPicking("from")}
      />
      <PlaceField
        label={tr("To", "Destino")}
        placeholder={tr("Address or place", "Dirección o lugar")}
        origin={from.kind === "me" ? (state.status === "done" ? state.from : undefined) : from}
        value={to}
        onChange={setTo}
        allowMe={false}
        onPickOnMap={() => setPicking("to")}
      />

      <Shortcuts planner={planner} />
      <AccessChoices planner={planner} />
      <details className="trip-settings">
        <summary>{tr("Walking & sorting", "Caminata y orden")}</summary>
        <TripControls planner={planner} />
      </details>
      {state.status === "locating" && (
        <p className="planner__status">{tr("Finding your location…", "Buscando tu ubicación…")}</p>
      )}
      {state.status === "loading" && (
        <p className="planner__status">{tr("Finding trips…", "Buscando viajes…")}</p>
      )}
      {state.status === "error" && (
        <p className="planner__status planner__status--error" role="alert">
          {state.message}{" "}
          <button type="button" className="link-button" onClick={refresh}>
            {tr("Try again", "Reintentar")}
          </button>
        </p>
      )}
      {state.status === "done" && state.savedAt !== undefined && (
        <p className="planner__status planner__status--error" role="status">
          {tr("No connection. This is the trip saved at", "Sin conexión. Viaje guardado a las")}{" "}
          {clockTime(new Date(state.savedAt).toISOString())}
          {tr(", without live bus info.", ", sin datos en vivo.")}{" "}
          <button type="button" className="link-button" onClick={refresh}>
            {tr("Try again", "Reintentar")}
          </button>
        </p>
      )}
      {state.status === "done" && !!state.plan.possibleNoShows?.length && (
        <div className="ghost-warning" role="status">
          {state.plan.possibleNoShows.map((leg) => (
            <div key={leg.trip_id}>
              <strong>
                {leg.live.ghost_reason
                  ? tr("✕ Ghost bus", "✕ Autobús fantasma")
                  : tr("Possible no-show", "Posible ausencia")}{" "}
                · {routeLabel(leg.route)} · {clockTime(leg.board.at)}
              </strong>
              {leg.live.ghost_reason
                ? ghostReason(leg.live.ghost_reason)
                : tr(
                    "No bus detected for this departure.",
                    "No se detectó el autobús de esta salida.",
                  )}
            </div>
          ))}
          {tr(
            "Choose another trip or check again before leaving.",
            "Elige otro viaje o vuelve a comprobar antes de salir.",
          )}
          <button type="button" className="link-button" onClick={refresh}>
            {tr("Check again", "Volver a comprobar")}
          </button>
        </div>
      )}
      {state.status === "done" &&
        !state.plan.possibleNoShows?.length &&
        !state.plan.options.length &&
        filtered && (
          <p role="status" className="planner__status">
            {planner.preferences.accessible
              ? tr(
                  "No matching trips with confirmed wheelchair access. Some stops or vehicles may lack access information.",
                  "No hay viajes con acceso confirmado para silla de ruedas. Pueden faltar datos de paradas o vehículos.",
                )
              : tr(
                  "No trips match these choices. Try another type of transit or allow more walking.",
                  "No hay viajes con estas opciones. Prueba otro transporte o permite caminar más.",
                )}
          </p>
        )}
      {state.status === "done" &&
        !filtered &&
        !state.plan.possibleNoShows?.length &&
        !state.plan.options.length &&
        (!state.plan.note || state.plan.note === "no_buses") && (
          <p role="status" className="planner__status">
            {tr(
              "No reachable trips within your walking limit. Try more walking or refresh.",
              "No hay viajes con ese límite a pie. Aumenta el límite o actualiza.",
            )}
          </p>
        )}
      {state.status === "done" && state.plan.note === "walk" && (
        <p className="planner__status">
          {tr("It's only about", "Son unos")} {minutes(state.plan.walk_only_s)}{" "}
          {tr(
            "on foot, so walking is quicker than waiting for a bus.",
            "a pie. Caminando llegas antes.",
          )}
        </p>
      )}
      {state.status === "done" &&
        !filtered &&
        state.plan.note &&
        state.plan.note !== "walk" &&
        state.plan.note !== "no_buses" && (
          <p className="planner__status">{NOTES[state.plan.note]}</p>
        )}

      {state.status === "done" && best && (
        <>
          <div className="journey-strip">
            <div className="journey-toolbar">
              <strong>
                {state.plan.options.length}{" "}
                {state.plan.options.length === 1 ? tr("trip", "viaje") : tr("trips", "viajes")}
              </strong>
              {!state.savedAt && <small>{tr("Updates every 30s", "Se actualiza cada 30 s")}</small>}
              {state.plan.options.length > 1 && (
                <div className="journey-arrows">
                  <button
                    type="button"
                    aria-label={tr("Previous trip", "Viaje anterior")}
                    disabled={!position}
                    onClick={() => goTo(position - 1)}
                  >
                    ‹
                  </button>
                  <span>
                    {position + 1}/{state.plan.options.length}
                  </span>
                  <button
                    type="button"
                    aria-label={tr("Next trip", "Viaje siguiente")}
                    disabled={position >= state.plan.options.length - 1}
                    onClick={() => goTo(position + 1)}
                  >
                    ›
                  </button>
                </div>
              )}
            </div>
            <ul
              ref={list}
              className="trips"
              onScroll={(e) => {
                const root = e.currentTarget;
                if (!root.scrollWidth || root.scrollWidth <= root.clientWidth) return;
                const step = (root.children[1] as HTMLElement | undefined)?.offsetLeft;
                if (!step) return;
                const i = Math.min(root.children.length - 1, Math.round(root.scrollLeft / step));
                visible.current = (root.children[i] as HTMLElement)?.dataset.key ?? null;
                setPosition(i);
              }}
              aria-label={tr("Trip options", "Opciones de viaje")}
            >
              {state.plan.options.map((option, i) => {
                const key = journeyKey(option);
                const open = selected === i && expanded === key;
                const notes = alerts(option);
                return (
                  <li key={key} data-key={key} className={`trip ${open ? "trip--open" : ""}`}>
                    <button
                      type="button"
                      className="trip__head"
                      aria-expanded={open}
                      onClick={() => {
                        goTo(i);
                        setExpanded(open ? null : key);
                        setSelected(open ? null : i);
                      }}
                    >
                      <TripSummary option={option} best={best} />
                    </button>
                    {open && (
                      <div className="trip__body">
                        <strong>
                          {tr("Trip time", "Duración")} ·{" "}
                          {minutes((timing(option).arrive - timing(option).leave) / 1000)}
                        </strong>
                        {notes.map((n) => (
                          <p
                            key={n.text}
                            className={
                              n.tone === "warn" ? "trip__alert--warn" : "trip__alert--good"
                            }
                          >
                            {n.text}
                          </p>
                        ))}
                        <Steps
                          option={option}
                          from={state.from}
                          to={state.to}
                          night={planner.preferences.night}
                        />
                        <button type="button" className="trip__map" onClick={onShowOnMap}>
                          {tr("Show on map", "Ver en el mapa")}
                        </button>
                        {!state.savedAt &&
                          option.legs.some((l) => l.type === "bus" && l.route_type === 3) && (
                            <button className="saved-row" onClick={onFollow}>
                              {tr("Follow my bus", "Seguir mi autobús")}
                            </button>
                          )}
                        <ScoreDetails option={option} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
          <details className="rank-help">
            <summary>{tr("How trips are ranked", "Cómo se ordenan los viajes")}</summary>
            {tr(
              "Live delays over 5 minutes or early arrivals over 1 minute rule out green. Within a color, current on-time trips come first. Green starts at 80, amber at 60. Missing route history keeps a ride amber. Green requires transfer data for connections. We compare 30 days of service and up to 90 days of arrivals at the same stop, direction and weekday within one hour. The score is a guide, not an arrival probability.",
              "Con más de 5 minutos de retraso o más de 1 de adelanto no se indica verde. Dentro de cada color se priorizan los viajes puntuales en vivo. Verde desde 80, ámbar desde 60. Sin historial de ruta se indica ámbar. Las conexiones requieren datos para aparecer en verde. Usamos 30 días de servicio y hasta 90 días de llegadas en la misma parada, dirección y día de la semana, con una hora de margen. La nota es orientativa.",
            )}
          </details>

          <p className="planner__footer">
            {tr(
              "Times use available vehicle delays ·",
              "Horarios ajustados con retrasos disponibles ·",
            )}{" "}
            <button type="button" className="link-button" onClick={refresh}>
              {tr("Refresh", "Actualizar")}
            </button>{" "}
            ·{" "}
            <button type="button" className="link-button" onClick={() => setTo(null)}>
              {tr("Clear trip", "Borrar viaje")}
            </button>
          </p>
        </>
      )}
    </section>
  );
}
