import { divIcon, type DivIcon, type Popup as MapPopup, type PopupEvent } from "leaflet";
import { useEffect, useRef, useState } from "react";
import {
  CircleMarker,
  Marker,
  Polyline,
  Popup,
  Tooltip,
  useMap,
  useMapEvents,
} from "react-leaflet";

import { fetchTrip, type Route, type TripDetail, type Vehicle, type VehicleDelays } from "../api";
import {
  capital,
  clockTime,
  delayText,
  destination,
  markerName,
  routeName,
  tidyName,
} from "../format";
import { dotRadius } from "../dots";
import { FRESHNESS, freshnessOf } from "../freshness";
import { tr } from "../language";
import { compass, LATENESS, latenessOf, pathBearing, type ColorMode } from "../lateness";
import { Age } from "./Age";
import { ghostAdvice, GhostTag, notMovingAdvice, useGhosts } from "./GhostTag";
import { GradeBadge } from "./GradeBadge";
import { isMetrorail, isTrain, markerHtml } from "./ModeIcon";
import { CLEAR_OF_CONTROLS } from "./popups";
import { RouteBadge } from "./RouteBadge";

interface Props {
  vehicles: Vehicle[];
  routes: Map<string, Route>;
  serverNow: number;
  clockOffsetMs: number;
  onSelectRoute: (routeId: string) => void;
  colorMode: ColorMode;
  /** A route or trip is chosen, so there are few enough vehicles to number them all. */
  numbered: boolean;
  /** One route is on the map: its number on every bus would only hide the line. */
  oneRoute?: boolean;
  /** The trips the rider is taking. The rest shrink to dots, so the path stays visible. */
  taking?: Set<string>;
  /** The bus the rider just said they're on, before there's a trip: bigger, with a ring. */
  mine?: string;
  issues?: VehicleDelays["issues"];
  delays: Record<string, number>;
  headings: Map<string, number>;
  /** Bumped when the map is tapped, to close the open bus and its path. */
  clearSignal: number;
  /** "I'm on this bus", from its popup. */
  onBoard: (vehicle: Vehicle, toward?: string) => void;
  /** The starting place is being chosen: tapping a bus means the rider is on it. */
  choosing: boolean;
}

const MPS_TO_MPH = 2.23694;

const TRIP_REFRESH_MS = 30_000;

/** The open bus's trip: fetched when its popup opens, refreshed while it stays open. */
function useTripDetail(tripId: string | null): { detail: TripDetail | null; failed: boolean } {
  const [detail, setDetail] = useState<TripDetail | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setDetail(null);
    setFailed(false);
    if (!tripId) return;
    const controller = new AbortController();
    const load = () =>
      fetchTrip(tripId, controller.signal)
        .then((d) => {
          setDetail(d);
          setFailed(false);
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException) return; // aborted: the popup closed
          console.warn(err);
          setFailed(true);
        });
    load();
    const id = window.setInterval(load, TRIP_REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(id);
    };
  }, [tripId]);
  return { detail, failed };
}

/** Where the bus stops next, and when. */
function NextStop({ detail: { latest, next_stop: next } }: { detail: TripDetail }) {
  if (!next) return null;
  // A rough estimate: assumes the bus stays as late as it is now.
  const late = latest && Math.abs(latest.delay_s) >= 60 ? latest.delay_s : 0;
  return (
    <div>
      {tr("Next stop:", "Próxima parada:")}{" "}
      <strong>{next.stop_name ? tidyName(next.stop_name) : next.stop_id}</strong>,{" "}
      {late ? tr("about", "aprox.") : tr("scheduled", "previsto")}{" "}
      {clockTime(Date.parse(next.scheduled_at) + late * 1000)}
    </div>
  );
}

function TripStats({
  detail,
  onSelectRoute,
}: {
  detail: TripDetail;
  onSelectRoute: (routeId: string) => void;
}) {
  const { latest, progress, history, route } = detail;
  return (
    <>
      <div className="bus-popup__row">
        {latest ? (
          <span>
            {capital(delayText(latest.delay_s))} {tr("at", "en")}{" "}
            {latest.stop_name ? tidyName(latest.stop_name) : latest.stop_id}, {clockTime(latest.at)}
          </span>
        ) : (
          tr("Hasn't reached its first stop yet", "Aún no llega a la primera parada")
        )}
      </div>
      <div className="bus-popup__row">
        {tr("Passed", "Pasó por")} {progress.stops_passed} {tr("of", "de")} {progress.stops_total}{" "}
        {tr("stops", "paradas")}
      </div>

      {history.judged > 0 && (
        <div className="bus-popup__row">
          {tr("This trip, last", "Este viaje, últimos")} {history.days}{" "}
          {tr("days: showed up", "días: llegó")} {history.showed_up} {tr("of", "de")}{" "}
          {history.judged}
          {history.typical_delay_s !== null && (
            <>
              {tr(", usually", ", normalmente")} {delayText(history.typical_delay_s)}
            </>
          )}
        </div>
      )}
      <div className="bus-popup__row">
        <GradeBadge grade={route.grade} />
        <span>
          {tr("Route", "Ruta")} {routeName(route)}
          {route.on_time_pct !== null && (
            <>
              {" "}
              · {Math.round(route.on_time_pct)}
              {tr("% of stops on time", "% de paradas a tiempo")}
            </>
          )}
        </span>
      </div>
      <button type="button" className="link-button" onClick={() => onSelectRoute(route.route_id)}>
        {tr("Open route report card", "Ver informe de la ruta")}
      </button>
    </>
  );
}

// From about here in, there is room for each vehicle's icon and number.
const NUMBERED_ZOOM = 14;
// And from here in, for bigger ones.
const CLOSE_ZOOM = 16;

// Reused, so an unchanged vehicle's marker isn't rebuilt on every update.
const icons = new Map<string, DivIcon>();
function vehicleIcon(
  train: boolean,
  label: string,
  color: string,
  extra: string,
  veryLate: boolean,
) {
  const html = markerHtml(train, label, color, extra, veryLate);
  let icon = icons.get(html);
  if (!icon) {
    icon = divIcon({ className: "vehicle-marker", html, iconSize: [0, 0], popupAnchor: [0, -14] });
    icons.set(html, icon);
  }
  return icon;
}

/** What the map shows now, a little past its edges. */
function useView() {
  const map = useMap();
  const read = () => ({ zoom: map.getZoom(), bounds: map.getBounds().pad(0.3) });
  const [view, setView] = useState(read);
  useMapEvents({ moveend: () => setView(read()), resize: () => setView(read()) });
  return view;
}

export function BusLayer(props: Props) {
  const stuck = useGhosts().notMoving;
  const { vehicles, routes, serverNow, onSelectRoute, colorMode, delays, headings, clearSignal } =
    props;
  const [openId, setOpenId] = useState<string | null>(null);
  const view = useView();
  // A tap on the empty map closes the popup (Leaflet does that) and forgets the bus here.
  useEffect(() => setOpenId(null), [clearSignal]);
  const openBus = openId ? vehicles.find((v) => v.vehicle_id === openId) : undefined;
  const { detail, failed } = useTripDetail(openBus?.trip_id ?? null);
  // The popup grows once the trip's details arrive; bring its top back into view.
  const popupRef = useRef<MapPopup | null>(null);
  const loadedTrip = detail?.trip_id;
  useEffect(() => {
    if (loadedTrip) popupRef.current?.update();
  }, [loadedTrip]);
  // GeoJSON is [lon, lat]; Leaflet wants [lat, lon].
  const path = detail?.shape?.coordinates.map(([lon, lat]) => [lat, lon] as [number, number]);

  return (
    <>
      {path && detail && (
        <Polyline
          positions={path}
          pathOptions={{ color: `#${detail.route.color ?? "334155"}`, weight: 5, opacity: 0.7 }}
          interactive={false}
        />
      )}
      {vehicles.map((v) => {
        const ageS = (serverNow - Date.parse(v.gps_ts)) / 1000;
        const issue = props.issues?.[v.vehicle_id];
        const ghost = issue && issue.trip_id === v.trip_id ? issue.reason : null;
        const freshness = freshnessOf(ageS);
        const lateness = latenessOf(delays[v.vehicle_id]);
        const { color, shape } =
          colorMode === "lateness" && v.trip_id !== null
            ? LATENESS[lateness]
            : FRESHNESS[freshness];
        // In lateness mode an old position fades, so stale buses still stand out.
        const faded = colorMode === "lateness" && (freshness === "stale" || freshness === "lost");
        const inService = v.trip_id !== null;
        const route = v.route_id ? routes.get(v.route_id) : undefined;
        const trip = detail && v.vehicle_id === openId && detail.trip_id === v.trip_id;
        // No reported or observed direction yet: read it off the trip's path once loaded.
        const heading =
          headings.get(v.vehicle_id) ??
          (trip && detail.shape ? pathBearing(detail.shape.coordinates, v) : undefined);
        const choosing = props.choosing && inService;
        const popup = choosing ? null : (
          <Popup {...CLEAR_OF_CONTROLS}>
            <div className="bus-popup">
              {ghost && (
                <strong className={`ghost-notice ${ghost === "late" ? "ghost-notice--late" : ""}`}>
                  <GhostTag reason={ghost} /> {ghostAdvice(ghost)}
                </strong>
              )}
              {!ghost && stuck.has(v.trip_id ?? "") && (
                <strong className="ghost-notice ghost-notice--stuck">{notMovingAdvice()}</strong>
              )}
              <div className="bus-popup__title">
                {route ? (
                  <>
                    <RouteBadge route={route} />
                    {trip && detail.headsign
                      ? tr("to ", "hacia ") + destination(detail.headsign)
                      : route.long_name && tidyName(route.long_name)}
                  </>
                ) : (
                  tr("Not in service", "Fuera de servicio")
                )}
              </div>
              {!ghost && inService && delays[v.vehicle_id] !== undefined && (
                <div className="bus-popup__row bus-popup__delay">
                  <span className="dot" data-shape={shape} style={{ background: color }} />
                  {capital(delayText(delays[v.vehicle_id]))}
                </div>
              )}
              {!ghost && trip && <NextStop detail={detail} />}
              <div className="bus-popup__muted">
                {tr("Position updated", "Ubicación actualizada")}{" "}
                <Age since={Date.parse(v.gps_ts)} clockOffsetMs={props.clockOffsetMs} />
              </div>
              {inService && (
                <button
                  type="button"
                  className="big-button"
                  onClick={() =>
                    props.onBoard(v, trip && detail.headsign ? destination(detail.headsign) : "")
                  }
                >
                  {isTrain(route?.route_type)
                    ? tr("I'm on this train", "Voy en este tren")
                    : tr("I'm on this bus", "Voy en este autobús")}
                </button>
              )}
              <details className="bus-popup__more" onToggle={() => popupRef.current?.update()}>
                <summary>{tr("More details", "Más detalles")}</summary>
                {route && route.long_name && (
                  <div className="bus-popup__row">
                    {tr("Route", "Ruta")} {routeName(route)} · {tidyName(route.long_name)}
                  </div>
                )}
                {heading !== undefined && (
                  <div className="bus-popup__row">
                    <span
                      className="heading-arrow"
                      style={{ transform: `rotate(${heading}deg)` }}
                      aria-hidden
                    >
                      ↑
                    </span>
                    {tr("Heading", "Dirección")} {compass(heading)}
                    {v.speed !== null && v.speed > 0.5 && (
                      <>
                        {" "}
                        {tr("at", "en")} {Math.round(v.speed * MPS_TO_MPH)} mph
                      </>
                    )}
                  </div>
                )}
                {ghost ? null : trip ? (
                  <TripStats detail={detail} onSelectRoute={onSelectRoute} />
                ) : (
                  inService &&
                  v.vehicle_id === openId && (
                    <div className="bus-popup__row bus-popup__muted">
                      {failed
                        ? tr(
                            "Couldn't load this trip's details.",
                            "No se pudieron cargar los detalles.",
                          )
                        : tr("Loading trip details…", "Cargando detalles…")}
                    </div>
                  )
                )}
                <div className="bus-popup__muted">
                  {isTrain(route?.route_type) ? tr("Train", "Tren") : tr("Bus", "Autobús")}{" "}
                  {v.vehicle_id}
                  {v.trip_id && (
                    <>
                      {" "}
                      {tr("· trip", "· viaje")} {v.trip_id}
                    </>
                  )}
                </div>
              </details>
            </div>
          </Popup>
        );
        const eventHandlers = {
          ...(choosing && { click: () => props.onBoard(v) }),
          popupopen: (e: PopupEvent) => {
            popupRef.current = e.popup;
            setOpenId(v.vehicle_id);
          },
          popupclose: () => setOpenId((id) => (id === v.vehicle_id ? null : id)),
        };
        const train = isTrain(route?.route_type);
        const numbers = props.numbered || view.zoom >= NUMBERED_ZOOM;
        const other = !!props.taking?.size && !props.taking.has(v.trip_id ?? "");
        // Always shown as a bus, so its caution sign isn't taken for trouble on the road.
        const veryLate = ghost === "late";
        const cross = ghost && !veryLate;
        // Metrorail stands out from the buses even on the whole-county map.
        const metrorail = isMetrorail(route?.route_type);
        if (
          !cross &&
          (!other || veryLate) &&
          inService &&
          (route || veryLate) &&
          (numbers || metrorail || veryLate) &&
          (v.vehicle_id === openId || view.bounds.contains([v.lat, v.lon]))
        )
          return (
            <Marker
              key={v.vehicle_id + "-icon"}
              position={[v.lat, v.lon]}
              icon={vehicleIcon(
                train,
                route && numbers && !metrorail && !props.oneRoute && !other
                  ? markerName(route)
                  : "",
                veryLate ? LATENESS.very_late.color : color,
                [
                  faded && "vehicle--faded",
                  view.zoom >= CLOSE_ZOOM && "vehicle--close",
                  // Solid, to tell the bus itself from the label on its line.
                  props.taking?.has(v.trip_id ?? "") && "vehicle--taking",
                  props.mine === v.trip_id && "vehicle--close vehicle--mine",
                ]
                  .filter(Boolean)
                  .join(" "),
                veryLate,
              )}
              zIndexOffset={props.mine === v.trip_id ? 300 : veryLate ? 200 : train ? 100 : 0}
              keyboard={false}
              eventHandlers={eventHandlers}
            >
              {popup}
            </Marker>
          );
        const dot = cross ? undefined : shape;
        return (
          <CircleMarker
            key={v.vehicle_id + (cross ? "-ghost" : "-regular")}
            center={[v.lat, v.lon]}
            radius={cross ? 12 : dotRadius(inService && !other ? 6 : 4, dot)}
            bubblingMouseEvents={false}
            pathOptions={{
              shape: dot,
              color: "#ffffff",
              weight: 1.5,
              fillColor: cross ? "#fff" : color,
              fillOpacity: !inService ? 0.45 : faded ? 0.5 : 0.95,
            }}
            eventHandlers={eventHandlers}
          >
            {cross && (
              <Tooltip permanent direction="center" className="ghost-cross">
                ×
              </Tooltip>
            )}
            {popup}
          </CircleMarker>
        );
      })}
    </>
  );
}
