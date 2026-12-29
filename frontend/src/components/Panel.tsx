import { useEffect, useRef, useState, type ReactNode } from "react";

import type { Route } from "../api";
import { routeLabel } from "../format";
import { tr } from "../language";
import type { ColorMode } from "../lateness";
import type { LegendItem } from "../legend";
import { Caution } from "./Caution";
import { RouteGhostWarning } from "./GhostTag";
import { MyAlerts } from "./MyAlerts";
import { ReportCardList } from "./ReportCardList";
import { RouteBadge } from "./RouteBadge";
import { RoutePicker } from "./RoutePicker";
import { RouteReportCard } from "./RouteReportCard";
import { Settings } from "./Settings";
import { TodayCard } from "./TodayCard";

export type Page = "Map" | "Plan" | "Stops" | "Saved" | "Reports" | "Settings";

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
  showOutOfService: boolean;
  onShowOutOfService: (show: boolean) => void;
  incidents: boolean;
  onIncidents: (enabled: boolean) => void;
  colorMode: ColorMode;
  onColorMode: (mode: ColorMode) => void;
  legend: LegendItem[];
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

const COLOR_MODES: { mode: ColorMode; label: string; caption: string }[] = [
  {
    mode: "lateness",
    label: tr("How late", "Retraso"),
    caption: tr("Estimated from each bus's next stop", "Estimación para la próxima parada"),
  },
  {
    mode: "freshness",
    label: tr("Last update", "Actualización"),
    caption: tr(
      "When each bus last sent its position",
      "Última ubicación enviada por cada autobús",
    ),
  },
];

export function Panel(props: Props) {
  const {
    routes,
    activeByRoute,
    selectedRouteId,
    onSelectRoute,
    showOutOfService,
    onShowOutOfService,
    colorMode,
    onColorMode,
    legend,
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
  const start = useRef<number | null>(null);
  const dragged = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (content.current) content.current.scrollTop = 0;
  }, [page]);
  const level = !expanded ? 0 : half ? 1 : 2;
  const waysInBar = mobile && !expanded && !summary && !!ways;
  const snap = (size: number) => {
    setHalf(size === 1);
    onExpanded(size > 0);
  };
  const pages: Page[] = ["Map", "Plan", "Stops", "Saved", "Reports"];
  const labels: Record<Page, string> = {
    Map: tr("Map", "Mapa"),
    Plan: tr("Plan", "Viaje"),
    Stops: tr("Stops", "Paradas"),
    Saved: tr("Saved", "Guardados"),
    Reports: tr("Reports", "Informes"),
    Settings: tr("Settings", "Ajustes"),
  };
  const icons = [
    "M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2z M9 3v16 M15 5v16",
    "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6",
    "M5 17V6q0-3 7-3t7 3v11q0 2-2 2H7q-2 0-2-2 M5 12h14 M8 15h1 M15 15h1 M7 19v2 M17 19v2",
    "M6 3h12v18l-6-4-6 4z",
    "M4 3v17h17 M9 15v-4 M14 15V5 M19 15V8",
  ];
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
            onPointerDown={(e) => {
              if (!mobile) return;
              dragged.current = false;
              start.current = e.clientY;
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerCancel={() => {
              start.current = null;
            }}
            onPointerUp={(e) => {
              if (start.current === null) return;
              const dy = start.current - e.clientY;
              start.current = null;
              if (Math.abs(dy) < 28) return;
              dragged.current = true;
              snap(level + Math.sign(dy) * (Math.abs(dy) > 160 ? 2 : 1));
            }}
            onClick={(e) => {
              if (e.detail && dragged.current) return;
              if (mobile && !expanded && page === "Map" && !selected && !summary) navigate("Plan");
              snap(
                expanded ? 0 : mobile && !selected && !summary && window.innerHeight > 600 ? 1 : 2,
              );
            }}
          >
            <span className="panel__title">
              {mobile && page !== "Map" && (expanded || (!summary && !selected))
                ? labels[page]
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
              snap(2);
            }}
          >
            {labels.Settings}
          </button>
        )}
        {mobile && expanded && half && (
          <button className="resize" onClick={() => snap(2)}>
            {tr("Expand", "Ampliar")}
          </button>
        )}
        <div
          ref={content}
          onFocusCapture={(e) => {
            if (mobile && half && e.target instanceof HTMLInputElement) snap(2);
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
              <summary className="section__title">{labels.Saved}</summary>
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
            <details className="section" open>
              <summary className="section__title">{tr("Map key", "Leyenda")}</summary>
              <div
                className="segmented"
                role="radiogroup"
                aria-label={tr("Color buses by", "Colorear autobuses por")}
              >
                {COLOR_MODES.map((m) => (
                  <button
                    key={m.mode}
                    type="button"
                    role="radio"
                    aria-checked={colorMode === m.mode}
                    className="segmented__option"
                    onClick={() => onColorMode(m.mode)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <label className="incident-toggle">
                <input
                  type="checkbox"
                  checked={props.incidents}
                  onChange={(e) => props.onIncidents(e.target.checked)}
                />
                {tr("Show crashes and roadblocks", "Mostrar choques y bloqueos")}
              </label>
              <div className="legend">
                <span className="field__label">
                  {COLOR_MODES.find((m) => m.mode === colorMode)?.caption}
                </span>
                <ul>
                  {legend.map((item) => (
                    <li key={item.key}>
                      <span
                        className="dot"
                        data-shape={item.shape}
                        style={{ background: item.color }}
                      />
                      <span>{item.label}</span>
                      <span className="legend__count">{item.count}</span>
                    </li>
                  ))}
                  <li>
                    <Caution size={16} />
                    <span>
                      {tr(
                        "30 minutes late or more. The next bus may come first.",
                        "30 minutos o más de retraso. El siguiente podría llegar antes.",
                      )}
                    </span>
                  </li>
                  <li>
                    <span className="key-cross" aria-hidden>
                      ✕
                    </span>
                    <span>
                      {tr(
                        "Bus with a problem. Don't wait for it.",
                        "Autobús con problemas. No lo esperes.",
                      )}
                    </span>
                  </li>
                </ul>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={showOutOfService}
                  onChange={(e) => onShowOutOfService(e.target.checked)}
                />
                {tr("Show buses not in service", "Mostrar autobuses fuera de servicio")}
              </label>
            </details>
          </div>
          <div hidden={mobile && page !== "Saved"}>
            <MyAlerts />
          </div>
          {mobile && page === "Settings" && (
            <Settings nearbyStart={props.nearbyStart} onNearbyStart={props.onNearbyStart} />
          )}
          {!mobile && (
            <details className="section">
              <summary className="section__title">{labels.Settings}</summary>
              <Settings />
            </details>
          )}
        </div>
      </aside>
      {mobile && (
        <nav className="dock" aria-label={tr("Navigation", "Navegación")}>
          {pages.map((item, i) => (
            <button
              key={item}
              aria-current={item === page ? "page" : undefined}
              onClick={() => {
                navigate(item);
                snap(
                  item === "Map"
                    ? page === "Map" && !expanded
                      ? 1
                      : 0
                    : item === "Plan" && window.innerHeight > 600
                      ? 1
                      : 2,
                );
              }}
            >
              <svg
                width="23"
                height="23"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d={icons[i]} />
              </svg>
              {labels[item]}
            </button>
          ))}
        </nav>
      )}
    </>
  );
}
