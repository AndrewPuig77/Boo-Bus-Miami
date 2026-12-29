import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

import type { Route } from "../api";
import { routeLabel } from "../format";
import { tr } from "../language";
import { Dock, PAGE_NAMES, type Page } from "./Dock";
import { RouteGhostWarning } from "./GhostTag";
import { MapKey, type MapKeyProps } from "./MapKey";
import { MyAlerts } from "./MyAlerts";
import { ReportCardList } from "./ReportCardList";
import { RouteBadge } from "./RouteBadge";
import { RoutePicker } from "./RoutePicker";
import { RouteReportCard } from "./RouteReportCard";
import { Settings } from "./Settings";
import { TodayCard } from "./TodayCard";

interface Props {
  mobile: boolean;
  page: Page;
  navigate: (page: Page) => void;
  stops: ReactNode;
  saved: ReactNode;
  /** Phones: open on nearby stops at launch. */
  nearbyStart: boolean;
  onNearbyStart: (on: boolean) => void;
  routes: Route[];
  activeByRoute: Map<string, number>;
  selectedRouteId: string;
  onSelectRoute: (routeId: string) => void;
  mapKey: MapKeyProps;
  expanded: boolean;
  /** Bumped to open the panel over only half a phone's screen. */
  halfSignal: number;
  onExpanded: (expanded: boolean) => void;
  /** The trip planner, first in the panel. */
  planner: ReactNode;
  /** Buttons for the chosen route's two directions. */
  ways?: ReactNode;
  /** Shown in the minimized bar instead of the route, e.g. the chosen trip. */
  summary?: ReactNode;
}

/** How much of a phone's screen the panel covers. */
const BAR = 0;
const HALF = 1;
const FULL = 2;
/** On a phone held sideways, half the screen is too little for the panel. */
const roomForHalf = () => window.innerHeight > 600;

// How far a finger has to pull the bar to move the panel one size, and two.
const DRAG_PX = 28;
const LONG_DRAG_PX = 160;

/** Pulling the panel's bar up or down. A drag also ends in a click, which `dragged` tells apart. */
function useBarDrag(enabled: boolean, onDrag: (sizes: number) => void) {
  const start = useRef<number | null>(null);
  const dragged = useRef(false);
  return {
    dragged,
    handlers: {
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        if (!enabled) return;
        dragged.current = false;
        start.current = e.clientY;
        e.currentTarget.setPointerCapture(e.pointerId);
      },
      onPointerCancel: () => {
        start.current = null;
      },
      onPointerUp: (e: PointerEvent<HTMLElement>) => {
        if (start.current === null) return;
        const up = start.current - e.clientY;
        start.current = null;
        if (Math.abs(up) < DRAG_PX) return;
        dragged.current = true;
        onDrag(Math.sign(up) * (Math.abs(up) > LONG_DRAG_PX ? 2 : 1));
      },
    },
  };
}

export function Panel(props: Props) {
  const {
    routes,
    activeByRoute,
    selectedRouteId,
    onSelectRoute,
    expanded,
    onExpanded,
    planner,
    summary,
    ways,
  } = props;
  const selected = routes.find((r) => r.route_id === selectedRouteId);

  const { mobile, page, navigate } = props;
  const [half, setHalf] = useState(false);
  // A bus was just chosen: leave half the screen for the map, so it can be seen.
  useEffect(() => {
    if (!props.halfSignal) return;
    setHalf(true);
    if (content.current) content.current.scrollTop = 0;
  }, [props.halfSignal]);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (content.current) content.current.scrollTop = 0;
  }, [page]);
  const level = !expanded ? BAR : half ? HALF : FULL;
  const waysInBar = mobile && !expanded && !summary && !!ways;
  const snap = (size: number) => {
    setHalf(size === HALF);
    onExpanded(size > BAR);
  };
  const { dragged, handlers } = useBarDrag(mobile, (sizes) => snap(level + sizes));
  const tapBar = () => {
    if (expanded) return snap(BAR);
    const empty = mobile && !selected && !summary;
    if (empty && page === "Map") navigate("Plan");
    snap(empty && roomForHalf() ? HALF : FULL);
  };
  const openPage = (next: Page) => {
    navigate(next);
    // The map's own button uncovers it; pressed again, it opens the key.
    if (next === "Map") snap(page === "Map" && !expanded ? HALF : BAR);
    else snap(next === "Plan" && roomForHalf() ? HALF : FULL);
  };
  return (
    <>
      <aside
        data-level={level}
        data-long-name={waysInBar && !!selected && routeLabel(selected).length > 4}
        className={`panel ${expanded ? "" : "panel--minimized"} ${waysInBar ? "panel--ways" : ""}`}
      >
        {/* The whole bar is the toggle, so it's an easy target on a phone. */}
        <h1 className="panel__heading">
          <button
            type="button"
            className="panel__bar"
            aria-expanded={expanded}
            aria-controls="panel-content"
            {...handlers}
            onClick={(e) => {
              if (!(e.detail && dragged.current)) tapBar();
            }}
          >
            <span className="panel__title">
              {mobile && page !== "Map" && (expanded || (!summary && !selected))
                ? PAGE_NAMES[page]
                : "Ya Viene Miami"}
            </span>
            {!expanded &&
              (summary ??
                (selected ? (
                  <RouteBadge route={selected} />
                ) : (
                  <span className="panel__cta" aria-hidden>
                    {mobile && page !== "Map" ? tr("Open", "Abrir") : tr("Where to?", "¿Adónde?")}
                  </span>
                )))}
            <span className="visually-hidden">
              {expanded
                ? tr("Minimize panel", "Minimizar panel")
                : tr("Open panel", "Abrir panel") + (selected ? " " + routeLabel(selected) : "")}
            </span>
            <span className={`panel__arrow ${expanded ? "panel__arrow--up" : ""}`} aria-hidden />
          </button>
        </h1>
        {waysInBar && ways}

        {mobile && expanded && page !== "Settings" && (
          <button
            className="settings-link"
            onClick={() => {
              navigate("Settings");
              snap(FULL);
            }}
          >
            {PAGE_NAMES.Settings}
          </button>
        )}
        {mobile && expanded && half && (
          <button className="resize" onClick={() => snap(FULL)}>
            {tr("Expand", "Ampliar")}
          </button>
        )}
        <div
          ref={content}
          onFocusCapture={(e) => {
            if (mobile && half && e.target instanceof HTMLInputElement) snap(FULL);
          }}
          className={`panel__content ${mobile && page === "Plan" ? "panel__content--plan" : ""}`}
          id="panel-content"
          inert={!expanded}
        >
          <p className="panel__tagline" hidden={mobile && page !== "Map"}>
            {tr(
              "See where your bus is, how late it is, and how often it actually shows up.",
              "Mira dónde está tu autobús, cuánto se retrasa y con qué frecuencia llega.",
            )}
          </p>

          <div hidden={mobile && page !== "Plan"}>{planner}</div>
          {mobile && page === "Stops" && props.stops}
          {mobile && page === "Saved" && props.saved}
          {!mobile && (
            <details className="section">
              <summary className="section__title">{PAGE_NAMES.Saved}</summary>
              {props.saved}
            </details>
          )}
          <div hidden={mobile && page !== "Map" && page !== "Reports"}>
            <RoutePicker
              routes={routes}
              activeByRoute={activeByRoute}
              selectedRouteId={selectedRouteId}
              onSelectRoute={onSelectRoute}
            />
            {!waysInBar && ways}
            {selectedRouteId && <RouteGhostWarning routeId={selectedRouteId} />}
            {selectedRouteId && (
              <details className="section" open>
                <summary className="section__title">
                  {tr("Route report card", "Informe de la ruta")}
                </summary>
                <p className="section__hint">
                  {tr(
                    "Click a stop on the map to see its next buses.",
                    "Toca una parada para ver los próximos autobuses.",
                  )}
                </p>
                <RouteReportCard routeId={selectedRouteId} />
              </details>
            )}
          </div>
          <div hidden={mobile && page !== "Reports"}>
            <details className="section" open={!selectedRouteId}>
              <summary className="section__title">
                {tr("How buses actually did", "Resultados del servicio")}
              </summary>
              <TodayCard onSelectRoute={onSelectRoute} />
            </details>

            <details className="section">
              <summary className="section__title">
                {tr("All route report cards", "Informes de todas las rutas")}
              </summary>
              <ReportCardList onSelectRoute={onSelectRoute} />
            </details>
          </div>
          <div hidden={mobile && page !== "Map"}>
            <MapKey {...props.mapKey} />
          </div>
          <div hidden={mobile && page !== "Saved"}>
            <MyAlerts />
          </div>
          {mobile && page === "Settings" && (
            <Settings nearbyStart={props.nearbyStart} onNearbyStart={props.onNearbyStart} />
          )}
          {!mobile && (
            <details className="section">
              <summary className="section__title">{PAGE_NAMES.Settings}</summary>
              <Settings />
            </details>
          )}
        </div>
      </aside>
      {mobile && <Dock page={page} onOpen={openPage} />}
    </>
  );
}
