import type { ReactNode } from "react";

import { routeLabel, type Route } from "../api";
import type { ColorMode } from "../lateness";
import { MyAlerts } from "./MyAlerts";
import { ReportCardList } from "./ReportCardList";
import { RouteBadge } from "./RouteBadge";
import { RoutePicker } from "./RoutePicker";
import { RouteReportCard } from "./RouteReportCard";
import { TodayCard } from "./TodayCard";

interface Props {
  routes: Route[];
  activeByRoute: Map<string, number>;
  selectedRouteId: string;
  onSelectRoute: (routeId: string) => void;
  showOutOfService: boolean;
  onShowOutOfService: (show: boolean) => void;
  colorMode: ColorMode;
  onColorMode: (mode: ColorMode) => void;
  legend: LegendItem[];
  expanded: boolean;
  onExpanded: (expanded: boolean) => void;
  /** The trip planner, first in the panel. */
  planner: ReactNode;
  /** Shown in the minimized bar instead of the route, e.g. the chosen trip. */
  summary?: ReactNode;
}

export interface LegendItem {
  key: string;
  label: string;
  /** Shorter label for the key on the map. */
  short: string;
  color: string;
  count: number;
}

const COLOR_MODES: { mode: ColorMode; label: string; caption: string }[] = [
  { mode: "lateness", label: "How late", caption: "Estimated from each bus's next stop" },
  { mode: "freshness", label: "Last update", caption: "When each bus last sent its position" },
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
  } = props;
  const selected = routes.find((r) => r.route_id === selectedRouteId);

  return (
    <aside className={`panel ${expanded ? "" : "panel--minimized"}`}>
      {/* The whole bar is the toggle, so it's an easy target on a phone. */}
      <h1 className="panel__heading">
        <button
          type="button"
          className="panel__bar"
          aria-expanded={expanded}
          aria-controls="panel-content"
          onClick={() => onExpanded(!expanded)}
        >
          <span className="panel__title">Ghost Bus Miami</span>
          {!expanded &&
            (summary ??
              (selected ? (
                <RouteBadge route={selected} />
              ) : (
                <span className="panel__cta" aria-hidden>
                  Where to?
                </span>
              )))}
          <span className="visually-hidden">
            {expanded
              ? "Minimize panel"
              : `Open panel${selected ? `, route ${routeLabel(selected)}` : " to plan a trip"}`}
          </span>
          <span className={`panel__arrow ${expanded ? "panel__arrow--up" : ""}`} aria-hidden />
        </button>
      </h1>

      {/* inert keeps the hidden controls out of the tab order while minimized. */}
      <div className="panel__content" id="panel-content" inert={!expanded}>
        <p className="panel__tagline">Where your bus is, and how much to trust it.</p>

        {planner}

        <RoutePicker
          routes={routes}
          activeByRoute={activeByRoute}
          selectedRouteId={selectedRouteId}
          onSelectRoute={onSelectRoute}
        />
        {selectedRouteId && (
          <details className="section" open>
            <summary className="section__title">Route report card</summary>
            <p className="section__hint">Click a stop on the map to see its next buses.</p>
            <RouteReportCard routeId={selectedRouteId} />
          </details>
        )}

        <details className="section" open={!selectedRouteId}>
          <summary className="section__title">How buses actually did</summary>
          <TodayCard onSelectRoute={onSelectRoute} />
        </details>

        <details className="section">
          <summary className="section__title">All route report cards</summary>
          <ReportCardList onSelectRoute={onSelectRoute} />
        </details>

        <details className="section" open>
          <summary className="section__title">Map key</summary>
          <div className="segmented" role="radiogroup" aria-label="Color buses by">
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
          <div className="legend">
            <span className="field__label">
              {COLOR_MODES.find((m) => m.mode === colorMode)?.caption}
            </span>
            <ul>
              {legend.map((item) => (
                <li key={item.key}>
                  <span className="dot" style={{ background: item.color }} />
                  <span>{item.label}</span>
                  <span className="legend__count">{item.count}</span>
                </li>
              ))}
            </ul>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={showOutOfService}
              onChange={(e) => onShowOutOfService(e.target.checked)}
            />
            Show buses not in service
          </label>
        </details>

        <MyAlerts />
      </div>
    </aside>
  );
}
