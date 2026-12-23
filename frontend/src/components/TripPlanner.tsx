import { useWalks, walkKey, walkTime } from "../walks";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { RollingBus } from "./BooBus";
import { tr } from "../language";
import { Shortcuts } from "./Commuter";
import {
  clockTime,
  capital,
  rideName,
  routeName,
  delayText,
  tidyName,
  toward,
  type PlanNote,
  type PlanOption,
  type RideLeg,
} from "../api";
import { endpointName, type Planner } from "../usePlanner";
import { Caution } from "./Caution";
import { notMovingAdvice } from "./GhostTag";
import { LongerWalk } from "./LongerWalk";
import type { LiveBuses } from "./BusPicker";
import { OnBoard } from "./OnBoard";
import { PlaceField } from "./PlaceField";
import {
  ScoreDetails,
  RideIcon,
  TripSummary,
  FasterNote,
  AccessChoices,
  TripControls,
  WalkDistance,
  WalkReview,
  atTime,
} from "./TripChoice";
import { defaults, journeyKey, timing, liveDelay, recommendation, type Pace } from "../ranking";
import type { LatLon } from "../api";

interface Props {
  planner: Planner;
  onFollow: () => void;
  /** Go through the open trip one step at a time on the map. */
  onGuide: () => void;
  /** Show the chosen trip on the map (minimizes the panel on phones). */
  onShowOnMap: () => void;
  /** Put everything back to how the app opens. */
  onReset: () => void;
  buses: LiveBuses;
  /** The starting place is being changed. */
  onEditingFrom: (editing: boolean) => void;
}

// A route that misses at least this share of its trips gets a warning.
const GHOST_WARNING_PCT = 10;
const LATE_WARNING_S = 5 * 60;

export function minutes(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim();
}

/** A walk's minutes, corrected when its path turns out longer than the planner guessed. */
function WalkMinutes({
  from,
  to,
  guess,
  pace,
}: {
  from: LatLon;
  to: LatLon;
  guess: number;
  pace: Pace;
}) {
  const walk = useWalks([{ from, to }]).get(walkKey({ from, to }));
  return <>{minutes(walkTime(guess, walk, pace))}</>;
}

function stopName(s: { name: string | null; stop_id: string }): string {
  return s.name ? tidyName(s.name) : tr("Stop ", "Parada ") + s.stop_id;
}

/** A route's grade in words: does it come, and does it keep to time? */
function recordText(record: NonNullable<RideLeg["record"]>): string | null {
  if (!record.grade) return null;
  if ((record.ghost_pct ?? 0) >= GHOST_WARNING_PCT)
    return tr("Often doesn't come", "A menudo no pasa");
  if (record.on_time_pct == null) return null;
  if (record.on_time_pct >= 80) return tr("Usually on time", "Suele ser puntual");
  if (record.on_time_pct >= 60) return tr("Sometimes not on time", "A veces no es puntual");
  return tr("Often not on time", "A menudo no es puntual");
}

const isVeryLate = (leg: RideLeg) => leg.live.ghost_reason === "late";

function ghostHeadline(leg: RideLeg): string {
  const ride = rideName(leg.route, leg.route_type);
  const name = capital(leg.route_type === 3 ? tr("", "el ") + ride : ride);
  switch (leg.live.ghost_reason) {
    case "stopped":
      return name + tr(" isn't moving. Don't wait for it.", " no se mueve. No lo esperes.");
    case "late":
      return (
        name +
        tr(
          " is very late. The next bus may come first.",
          " va muy tarde. El siguiente podría llegar antes.",
        )
      );
    case undefined:
    case null:
      return name + tr(" may not come.", " podría no pasar.");
    default:
      return name + tr(" had a problem. Don't wait for it.", " tuvo un problema. No lo esperes.");
  }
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
  bus_gone: tr(
    "We can't see your bus right now. It may have finished its trip. Tap Change to choose again.",
    "No vemos tu autobús ahora. Quizá terminó su viaje. Toca Cambiar para elegir de nuevo.",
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
    const label = routeName(r.route);
    if (r.live.not_moving)
      out.push({
        tone: "warn",
        text: label + ": " + notMovingAdvice(),
      });
    const ghost = r.on_board ? null : r.record?.ghost_pct;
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
  pace,
}: {
  option: PlanOption;
  from: LatLon;
  to: LatLon;
  night: boolean;
  pace: Pace;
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
              {tr("Walk", "Camina")}{" "}
              <WalkMinutes
                from={previous?.type === "bus" ? previous.alight : from}
                to={leg.to ?? to}
                guess={leg.duration_s}
                pace={pace}
              />{" "}
              {tr("to", "hasta")}{" "}
              {leg.to ? <strong>{stopName(leg.to)}</strong> : tr("your destination", "tu destino")}
              <WalkDistance
                from={previous?.type === "bus" ? previous.alight : from}
                to={leg.to ?? to}
              />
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
            </div>
            {!leg.on_board && record && recordText(record) && (
              <div className="steps__record">{recordText(record)}</div>
            )}
            <div>
              {leg.on_board ? (
                <strong>{tr("You're on it now", "Ya vas a bordo")}</strong>
              ) : (
                <>
                  {tr("Get on at", "Sube a las")} {atTime(leg.board.at, leg)}
                </>
              )}
              {liveDelay(leg) != null && leg.live.delay_s !== null && (
                <span className="steps__live" data-warning={Math.abs(leg.live.delay_s) >= 30}>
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

/** A section that stays closed until it's wanted. */
function Fold({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <details className="card fold">
      <summary>
        <span>
          <h3>{title}</h3>
          <small>{note}</small>
        </span>
        <span className="fold__toggle" aria-hidden>
          <span>{tr("Show", "Ver")} ▼</span>
          <span>{tr("Hide", "Ocultar")} ▲</span>
        </span>
      </summary>
      {children}
    </details>
  );
}

/** "Where to?": the best trip from here (or anywhere) to a place, then everything else. */
export function TripPlanner({
  planner,
  onShowOnMap,
  onFollow,
  onGuide,
  onReset,
  buses,
  onEditingFrom,
}: Props) {
  const { from, setFrom, to, setTo, setPicking, state, setSelected, refresh } = planner;
  const { newer, lost, updating } = planner;
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const results = useRef<HTMLDivElement>(null);
  const p = planner.preferences;
  useEffect(() => setEditing(false), [from, to]);

  const plan = state.status === "done" ? state.plan : null;
  const options = plan?.options ?? [];
  const find = (key?: string | null) => options.find((o) => journeyKey(o) === key);
  // The trip held on screen as best, even if it has since run into trouble.
  const best = find(plan?.best) ?? options[0];
  const faster = find(plan?.faster);
  // Best overall puts the best trip first and the quicker one next; other orders are as sorted.
  const listed = (
    p.priority === "reliable"
      ? [best, faster, ...options.filter((o) => o !== best && o !== faster)]
      : options
  ).filter((o): o is PlanOption => !!o && !(o === best && lost[journeyKey(o)]));
  const working = options.filter((o) => !lost[journeyKey(o)]);
  // Other trips are described against the best one that still works.
  const reference = best && {
    option: best,
    ...timing(lost[journeyKey(best)] ? (recommendation(working, p.night)?.option ?? best) : best),
  };
  const opened = find(expanded);
  const shown = opened ?? best;
  const filtered =
    state.status === "done" &&
    state.plan.note !== "no_schedule" &&
    state.plan.note !== "bus_gone" &&
    (p.accessible || p.roomy || p.transit !== "all");

  const showTop = () =>
    requestAnimationFrame(() => {
      results.current?.scrollIntoView();
      results.current?.focus({ preventScroll: true });
    });
  const open = (option: PlanOption) => {
    setExpanded(journeyKey(option));
    setSelected(options.indexOf(option));
    showTop();
  };
  const backToTrips = () => {
    const from = expanded;
    setExpanded(null);
    // Return to the trip that was open, not the top of the page.
    requestAnimationFrame(() => {
      const cards = results.current?.querySelectorAll<HTMLElement>("[data-key]") ?? [];
      const card = [...cards].find((c) => c.dataset.key === from);
      card?.scrollIntoView({ block: "center" });
      card?.querySelector("button")?.focus({ preventScroll: true });
    });
  };
  const showNewer = () => {
    setExpanded(null);
    planner.showNewer();
    showTop();
  };

  const problems = (option?: PlanOption) =>
    option && lost[journeyKey(option)] === "problem"
      ? option.legs.filter(
          (l): l is RideLeg =>
            l.type === "bus" && (!!l.live.ghost_reason || l.live.possible_no_show === true),
        )
      : [];
  const shownLost = shown && lost[journeyKey(shown)];
  // Buses already explained on a card above aren't listed again.
  const explained = [...problems(shown), ...(opened ? [] : problems(faster))];
  const leftOut = (plan?.possibleNoShows ?? []).filter(
    (l) => !explained.some((t) => t.trip_id === l.trip_id),
  );
  const busProblems = leftOut.length > 0 && (
    <section className="card" role="status">
      <h3 className="card__problem">
        {leftOut.every(isVeryLate) ? <Caution /> : "✕"}{" "}
        {tr("Bus problems", "Problemas de autobuses")}
      </h3>
      {leftOut.map((leg) => (
        <p key={leg.trip_id}>
          <strong>{ghostHeadline(leg)}</strong>{" "}
          <span className="card__quiet">
            {tr("Scheduled for", "Programado para las")} {clockTime(leg.board.at)}
          </span>
        </p>
      ))}
      {!options.length && (
        <button type="button" className="big-button" onClick={refresh}>
          {tr("Check again", "Volver a comprobar")}
        </button>
      )}
    </section>
  );
  const active =
    Number(p.transit !== "all") +
    Number(p.accessible) +
    Number(p.walk !== defaults.walk) +
    Number(p.pace !== defaults.pace) +
    Number(p.roomy) +
    Number(p.night);
  // Sorting is chosen elsewhere, so it stays.
  const clear = (
    <button
      type="button"
      className="big-button"
      onClick={() => planner.changePreferences({ ...defaults, priority: p.priority })}
    >
      ✕ {tr("Clear filters", "Quitar filtros")}
    </button>
  );
  const saves =
    best && faster ? Math.round((timing(best).arrive - timing(faster).arrive) / 60000) : 0;
  // Fresh times can end the advantage while the trip is still held on screen.
  const lessReliable =
    best &&
    faster &&
    (timing(faster).tier > timing(best).tier || timing(faster).score < timing(best).score);
  const paired =
    !!best && !!faster && !lost[journeyKey(best)] && !lost[journeyKey(faster)] && saves > 0;
  const directions = (option: PlanOption, main: boolean) => (
    <button
      type="button"
      className={`big-button ${main ? "big-button--main" : ""}`}
      onClick={() => open(option)}
    >
      {tr("See directions", "Ver indicaciones")}
    </button>
  );

  return (
    <section className="planner" aria-label={tr("Plan a trip", "Planear viaje")}>
      {!opened && (
        <section className="card">
          <h3>
            {tr("Your trip", "Tu viaje")}
            {updating && <small role="status"> {tr("Updating…", "Actualizando…")}</small>}
          </h3>
          {to && !editing && state.status !== "error" ? (
            <div className="your-trip">
              <span>
                <strong>
                  {endpointName(
                    from.kind === "bus" && plan?.bus ? { ...from, toward: toward(plan.bus) } : from,
                  )}
                </strong>
                <br />
                {tr("to", "a")} <strong>{endpointName(to)}</strong>
              </span>
              {from.kind === "bus" && plan?.bus && !(state.status === "done" && state.savedAt) && (
                <OnBoard
                  key={from.trip_id}
                  planner={planner}
                  from={from}
                  bus={plan.bus}
                  option={shown}
                />
              )}
              <span className="card__pair">
                <button type="button" className="big-button" onClick={() => setEditing(true)}>
                  {tr("Change", "Cambiar")}
                </button>
                <button type="button" className="big-button" onClick={onReset}>
                  ✕ {tr("Exit trip", "Salir")}
                </button>
              </span>
            </div>
          ) : (
            <>
              <PlaceField
                label={tr("From", "Origen")}
                placeholder={tr("Address or place", "Dirección o lugar")}
                value={from}
                onChange={(e) => setFrom(e ?? { kind: "me" })}
                allowMe
                onPickOnMap={() => setPicking("from")}
                buses={buses}
                onEditing={onEditingFrom}
              />
              <PlaceField
                label={tr("To", "Destino")}
                placeholder={tr("Address or place", "Dirección o lugar")}
                origin={
                  from.kind === "me" ? (state.status === "done" ? state.from : undefined) : from
                }
                value={to}
                onChange={setTo}
                allowMe={false}
                onPickOnMap={() => setPicking("to")}
              />
              {!to && <Shortcuts planner={planner} />}
              {editing && (
                <button type="button" className="big-button" onClick={() => setEditing(false)}>
                  {tr("Done", "Listo")}
                </button>
              )}
            </>
          )}
        </section>
      )}
      {state.status === "locating" && (
        <p className="planner__status">{tr("Finding your location…", "Buscando tu ubicación…")}</p>
      )}
      {state.status === "loading" && (
        <div className="planner__status finding">
          <p>{tr("Finding trips…", "Buscando viajes…")}</p>
          <RollingBus />
        </div>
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
      {state.status === "done" &&
        !state.plan.possibleNoShows?.length &&
        !state.plan.options.length &&
        filtered && (
          <div role="status" className="planner__status no-match">
            <p>
              {planner.preferences.accessible
                ? tr(
                    "No matching trips with confirmed wheelchair access. Some stops or vehicles may lack access information.",
                    "No hay viajes con acceso confirmado para silla de ruedas. Pueden faltar datos de paradas o vehículos.",
                  )
                : tr(
                    "No trips match your filters. Clear them to see every trip.",
                    "No hay viajes con tus filtros. Quítalos para ver todos los viajes.",
                  )}
            </p>
            {clear}
          </div>
        )}
      {state.status === "done" &&
        !filtered &&
        !state.plan.possibleNoShows?.length &&
        !state.plan.options.length &&
        (!state.plan.note || state.plan.note === "no_buses") && (
          <p role="status" className="planner__status">
            {state.plan.bus
              ? state.plan.bus.get_off != null
                ? tr(
                    "No trip works from that stop. Try “Best stop for this trip”.",
                    "No hay viaje desde esa parada. Prueba “La mejor parada”.",
                  )
                : tr(
                    "No trip found from the stops your bus has left.",
                    "No hay viaje desde las paradas que le quedan a tu autobús.",
                  )
              : tr(
                  "No trips leave in the next 90 minutes from stops a short walk away.",
                  "No hay viajes en los próximos 90 minutos desde paradas cercanas.",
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

      {state.status === "done" &&
        !state.savedAt &&
        !options.length &&
        p.walk > 0 &&
        !!state.plan.note?.match(/^no_(stops|buses)/) && (
          <LongerWalk planner={planner} state={state} />
        )}
      {state.status === "done" && planner.farther > 0 && options.length > 0 && !opened && (
        <p className="planner__status">
          {tr("Showing trips with up to", "Viajes con hasta")} {planner.farther}{" "}
          {tr("min of walking.", "min a pie.")}{" "}
          <button type="button" className="link-button" onClick={() => planner.walkFarther(0)}>
            {tr("Back to shorter walks", "Volver a menos caminata")}
          </button>
        </p>
      )}

      {!best && busProblems}
      {state.status === "done" && best && reference && (
        <div className="results" ref={results} tabIndex={-1}>
          {opened && (
            <button type="button" className="big-button back-to-trips" onClick={backToTrips}>
              ‹ {tr("Back to trips", "Volver a los viajes")}
            </button>
          )}
          <div role="status">
            {shownLost ? (
              <div className="card card--problem trip-trouble">
                {problems(shown).map((leg) => (
                  <h3 key={leg.trip_id} className="card__problem">
                    {isVeryLate(leg) ? <Caution /> : "✕"} {ghostHeadline(leg)}
                  </h3>
                ))}
                {shownLost === "problem" ? (
                  <p>
                    {tr("This trip may not work now.", "Este viaje podría no funcionar ahora.")}
                  </p>
                ) : (
                  <h3>
                    {tr("This trip is no longer available", "Este viaje ya no está disponible")}
                  </h3>
                )}
                <button type="button" className="big-button big-button--main" onClick={showNewer}>
                  {working.length
                    ? tr("See the new best trip", "Ver el nuevo mejor viaje")
                    : tr("See what's available", "Ver qué hay disponible")}
                </button>
              </div>
            ) : (
              newer && (
                <button type="button" className="big-button big-button--main" onClick={showNewer}>
                  {tr("New times available", "Hay nuevos horarios")}
                </button>
              )
            )}
          </div>
          {opened ? (
            <article className="card trip trip--open" data-key={expanded}>
              <div className="trip__head">
                <TripSummary
                  option={opened}
                  best={reference}
                  lost={lost[journeyKey(opened)]}
                  view="open"
                />
              </div>
              <div className="trip__body">
                <strong>
                  {tr("Trip time", "Duración")} ·{" "}
                  {minutes((timing(opened).arrive - timing(opened).leave) / 1000)}
                </strong>
                {(shownLost ? [] : alerts(opened)).map((n) => (
                  <p
                    key={n.text}
                    className={n.tone === "warn" ? "trip__alert--warn" : "trip__alert--good"}
                  >
                    {n.text}
                  </p>
                ))}
                <Steps
                  option={opened}
                  from={state.from}
                  to={state.to}
                  night={p.night}
                  pace={p.pace}
                />
                <button type="button" className="big-button big-button--main" onClick={onGuide}>
                  {tr("Start trip guide", "Empezar guía del viaje")}
                </button>
                <button type="button" className="big-button" onClick={onShowOnMap}>
                  {tr("Show on map", "Ver en el mapa")}
                </button>
                {(() => {
                  // Getting on: from here the trip counts down the stops.
                  const ride = opened.legs.find((l): l is RideLeg => l.type === "bus");
                  if (state.savedAt || !ride || ride.on_board || ride.live.status !== "tracking")
                    return null;
                  return (
                    <button
                      type="button"
                      className="big-button"
                      onClick={() =>
                        planner.setFrom({
                          kind: "bus",
                          trip_id: ride.trip_id,
                          route: { ...ride.route, route_type: ride.route_type },
                          toward: toward(ride),
                          lat: ride.board.lat,
                          lon: ride.board.lon,
                          get_off: ride.alight.sequence,
                        })
                      }
                    >
                      {ride.route_type === 3
                        ? tr("I'm on this bus now", "Ya voy en este autobús")
                        : tr("I'm on this train now", "Ya voy en este tren")}
                    </button>
                  );
                })()}
                {!state.savedAt &&
                  opened.legs.some((l) => l.type === "bus" && l.route_type === 3) && (
                    <button className="saved-row" onClick={onFollow}>
                      {tr("Follow my bus", "Seguir mi autobús")}
                    </button>
                  )}
                <ScoreDetails option={opened} />
              </div>
            </article>
          ) : (
            <>
              {listed.length > 0 && (
                <section className="card card--trips">
                  <h3>
                    {tr("Trips", "Viajes")} <small>({listed.length})</small>
                  </h3>
                  {options.length > 1 && (
                    <div
                      className="show-first"
                      role="group"
                      aria-label={tr("Show first", "Mostrar primero")}
                    >
                      <strong>{tr("Show first:", "Mostrar primero:")}</strong>
                      {(
                        [
                          ["reliable", tr("Best overall", "Mejor en general")],
                          ["earliest", tr("Arrives first", "Llega antes")],
                          ["walk", tr("Less walking", "Caminar menos")],
                          ["transfers", tr("Fewer transfers", "Menos transbordos")],
                        ] as const
                      ).map(([priority, label]) => (
                        <button
                          key={priority}
                          type="button"
                          className="big-button"
                          aria-pressed={p.priority === priority}
                          onClick={() => planner.changePreferences({ ...p, priority })}
                        >
                          {p.priority === priority && "✓ "}
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                  <ul className="trips">
                    {listed.map((option) => {
                      const key = journeyKey(option);
                      if (option === best)
                        return (
                          <li
                            key={key}
                            data-key={key}
                            className={`card card--best ${reference.tier ? "card--unsure" : ""}`}
                          >
                            <h3>
                              {paired && lessReliable
                                ? tr("Best trip: most reliable", "Mejor viaje: más confiable")
                                : tr("Best trip", "Mejor viaje")}
                            </h3>
                            <TripSummary option={best} best={reference} view="best" />
                            {directions(best, true)}
                          </li>
                        );
                      if (option === faster)
                        return (
                          <li key={key} data-key={key} className="card card--faster">
                            {!paired && !lost[journeyKey(faster)] && (
                              <h3>{tr("Another trip", "Otro viaje")}</h3>
                            )}
                            {paired && (
                              <>
                                <h3>
                                  {lessReliable
                                    ? tr(
                                        "Faster, but less reliable",
                                        "Más rápido, pero menos confiable",
                                      )
                                    : tr("Faster trip", "Viaje más rápido")}
                                </h3>
                                <strong className="card__saves">
                                  {tr("Saves", "Ahorra")} {saves} min
                                </strong>
                              </>
                            )}
                            <TripSummary
                              option={faster}
                              best={reference}
                              lost={lost[journeyKey(faster)]}
                              view="faster"
                            />
                            {!lost[journeyKey(faster)] && <FasterNote option={faster} />}
                            {!lost[journeyKey(faster)] && directions(faster, false)}
                          </li>
                        );
                      return (
                        <li key={key} data-key={key} className="trip">
                          <button type="button" className="trip__head" onClick={() => open(option)}>
                            <TripSummary option={option} best={reference} lost={lost[key]} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
              {busProblems}
            </>
          )}
        </div>
      )}
      {!opened && (
        <Fold
          title={tr("Filters and more", "Filtros y más")}
          note={
            active
              ? `${active} ${active === 1 ? tr("choice on", "opción activa") : tr("choices on", "opciones activas")}`
              : tr("Wheelchair, walking, save a place", "Silla de ruedas, caminata, guardar")
          }
        >
          {active > 0 && clear}
          <AccessChoices planner={planner} />
          <TripControls planner={planner} />
          {to && (
            <>
              <h4>{tr("Save this place", "Guardar este lugar")}</h4>
              <Shortcuts planner={planner} />
            </>
          )}
          <details className="rank-help">
            <summary>{tr("How trips are ranked", "Cómo se ordenan los viajes")}</summary>
            {tr(
              "Live delays over 5 minutes or early arrivals over 1 minute rule out green. Within a color, current on-time trips come first. A quicker, less reliable trip is offered beside the best one when it still saves about 10 minutes after counting the time likely lost if a bus does not come or a connection is missed. Green starts at 80, amber at 60. Missing route history keeps a ride amber. Green requires transfer data for connections. We compare 30 days of service and up to 90 days of arrivals at the same stop, direction and weekday within one hour. The score is a guide, not an arrival probability.",
              "Con más de 5 minutos de retraso o más de 1 de adelanto no se indica verde. Dentro de cada color se priorizan los viajes puntuales en vivo. Junto al mejor viaje se ofrece otro más rápido y menos confiable si aún ahorra unos 10 minutos tras contar el tiempo que se perdería si un autobús no pasa o se pierde una conexión. Verde desde 80, ámbar desde 60. Sin historial de ruta se indica ámbar. Las conexiones requieren datos para aparecer en verde. Usamos 30 días de servicio y hasta 90 días de llegadas en la misma parada, dirección y día de la semana, con una hora de margen. La nota es orientativa.",
            )}
          </details>
        </Fold>
      )}
    </section>
  );
}
