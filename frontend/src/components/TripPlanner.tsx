import { useEffect, useRef, useState, type ReactNode } from "react";

import type { PlanOption, RideLeg } from "../api";
import { tr } from "../language";
import { defaults, journeyKey, recommendation, timing, type Preferences } from "../ranking";
import type { Planner } from "../usePlanner";
import type { LiveBuses } from "./BusPicker";
import { Shortcuts } from "./HomeAndWork";
import { LongerWalk } from "./LongerWalk";
import { OpenTrip } from "./OpenTrip";
import { SearchStatus } from "./SearchStatus";
import { AccessChoices, TripControls } from "./TripFilters";
import { TripList } from "./TripList";
import { BusProblems, TripTrouble } from "./TripTrouble";
import { YourTrip } from "./YourTrip";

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
          <h2>{title}</h2>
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

/** How many choices differ from how the app starts. Sorting is chosen elsewhere. */
const filtersOn = (p: Preferences) =>
  [
    p.transit !== "all",
    p.accessible,
    p.walk !== defaults.walk,
    p.pace !== defaults.pace,
    p.roomy,
    p.night,
  ].filter(Boolean).length;

function FiltersAndMore({ planner, clear }: { planner: Planner; clear: ReactNode }) {
  const active = filtersOn(planner.preferences);
  return (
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
      {planner.to && (
        <>
          <h3>{tr("Save this place", "Guardar este lugar")}</h3>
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
  );
}

/** The rides that got a trip into trouble. */
const troubled = (option: PlanOption) =>
  option.legs.filter(
    (l): l is RideLeg =>
      l.type === "bus" && (!!l.live.ghost_reason || l.live.possible_no_show === true),
  );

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
  const { from, to, state, setSelected, lost, preferences: p } = planner;
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => setEditing(false), [from, to]);
  const results = useRef<HTMLDivElement>(null);

  const found = state.status === "done" ? state : null;
  const plan = found?.plan;
  const options = plan?.options ?? [];
  const find = (key?: string | null) => options.find((o) => journeyKey(o) === key);
  const lostOf = (option: PlanOption) => lost[journeyKey(option)];
  // The trip held on screen as best, even if it has since run into trouble.
  const best = find(plan?.best) ?? options[0];
  const faster = find(plan?.faster);
  const working = options.filter((o) => !lostOf(o));
  // Other trips are described against the best one that still works.
  const reference = best && {
    option: best,
    ...timing(lostOf(best) ? (recommendation(working, p.night)?.option ?? best) : best),
  };
  const opened = find(expanded);
  const shown = opened ?? best;

  const problems = (option?: PlanOption) =>
    option && lostOf(option) === "problem" ? troubled(option) : [];
  const shownLost = shown && lostOf(shown);
  // Buses already explained on a card above aren't listed again.
  const explained = [...problems(shown), ...(opened ? [] : problems(faster))];
  const leftOut = (plan?.possibleNoShows ?? []).filter(
    (l) => !explained.some((t) => t.trip_id === l.trip_id),
  );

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
    const left = expanded;
    setExpanded(null);
    // Return to the trip that was open, not the top of the page.
    requestAnimationFrame(() => {
      const cards = results.current?.querySelectorAll<HTMLElement>("[data-key]") ?? [];
      const card = [...cards].find((c) => c.dataset.key === left);
      card?.scrollIntoView({ block: "center" });
      card?.querySelector("button")?.focus({ preventScroll: true });
    });
  };
  const showNewer = () => {
    setExpanded(null);
    planner.showNewer();
    showTop();
  };

  const filtered =
    !!plan &&
    plan.note !== "no_schedule" &&
    plan.note !== "bus_gone" &&
    (p.accessible || p.roomy || p.transit !== "all");
  // A longer walk could help when nothing is near, unless the rider chose not to walk.
  const tryLongerWalk =
    found &&
    !found.savedAt &&
    !options.length &&
    p.walk > 0 &&
    /^no_(stops|buses)/.test(found.plan.note ?? "");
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

  return (
    <section className="planner" aria-label={tr("Plan a trip", "Planear viaje")}>
      {!opened && (
        <YourTrip
          planner={planner}
          buses={buses}
          shown={shown}
          editing={editing}
          setEditing={setEditing}
          onReset={onReset}
          onEditingFrom={onEditingFrom}
        />
      )}
      <SearchStatus planner={planner} filtered={filtered} clear={clear} />
      {tryLongerWalk && <LongerWalk planner={planner} state={found} />}
      {planner.farther > 0 && options.length > 0 && !opened && (
        <p className="planner__status">
          {tr("Showing trips with up to", "Viajes con hasta")} {planner.farther}{" "}
          {tr("min of walking.", "min a pie.")}{" "}
          <button type="button" className="link-button" onClick={() => planner.walkFarther(0)}>
            {tr("Back to shorter walks", "Volver a menos caminata")}
          </button>
        </p>
      )}

      {!best && <BusProblems legs={leftOut} onCheckAgain={planner.refresh} />}
      {found && best && reference && (
        <div className="results" ref={results} tabIndex={-1}>
          {opened && (
            <button type="button" className="big-button back-to-trips" onClick={backToTrips}>
              ‹ {tr("Back to trips", "Volver a los viajes")}
            </button>
          )}
          <div role="status">
            {shownLost && (
              <TripTrouble
                why={shownLost}
                legs={problems(shown)}
                othersWork={working.length > 0}
                onShowNewer={showNewer}
              />
            )}
            {!shownLost && planner.newer && (
              <button type="button" className="big-button big-button--main" onClick={showNewer}>
                {tr("New times available", "Hay nuevos horarios")}
              </button>
            )}
          </div>
          {opened ? (
            <OpenTrip
              planner={planner}
              state={found}
              option={opened}
              best={reference}
              lost={shownLost}
              onGuide={onGuide}
              onShowOnMap={onShowOnMap}
              onFollow={onFollow}
            />
          ) : (
            <>
              <TripList
                options={options}
                best={best}
                faster={faster}
                reference={reference}
                lost={lost}
                preferences={p}
                onPreferences={planner.changePreferences}
                onOpen={open}
              />
              <BusProblems legs={leftOut} />
            </>
          )}
        </div>
      )}
      {!opened && <FiltersAndMore planner={planner} clear={clear} />}
    </section>
  );
}
