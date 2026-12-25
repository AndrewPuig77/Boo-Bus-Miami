import { useEffect, useRef, useState, type ReactNode } from "react";

import type { PlanOption, RideLeg } from "../api";
import { clockTime, toward } from "../format";
import { tr } from "../language";
import { defaults, journeyKey, recommendation, timing } from "../ranking";
import { ghostHeadline, isVeryLate } from "../tripWarnings";
import { endpointName, type Planner } from "../usePlanner";
import type { LiveBuses } from "./BusPicker";
import { Caution } from "./Caution";
import { Shortcuts } from "./HomeAndWork";
import { LongerWalk } from "./LongerWalk";
import { OnBoard } from "./OnBoard";
import { OpenTrip } from "./OpenTrip";
import { PlaceField } from "./PlaceField";
import { SearchStatus } from "./SearchStatus";
import { FasterNote, TripSummary } from "./TripChoice";
import { AccessChoices, TripControls } from "./TripFilters";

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
      <SearchStatus planner={planner} filtered={filtered} clear={clear} />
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
            <OpenTrip
              planner={planner}
              state={state}
              option={opened}
              best={reference}
              lost={shownLost}
              onGuide={onGuide}
              onShowOnMap={onShowOnMap}
              onFollow={onFollow}
            />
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
