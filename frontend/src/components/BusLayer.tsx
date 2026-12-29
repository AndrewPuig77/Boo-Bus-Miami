import { divIcon, type DivIcon, type Popup as MapPopup, type PopupEvent } from "leaflet";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CircleMarker,
  Marker,
  Polyline,
  Popup,
  Tooltip,
  useMap,
  useMapEvents,
} from "react-leaflet";

import type { GhostReason, Route, Vehicle, VehicleDelays } from "../api";
import { dotRadius } from "../dots";
import { markerName } from "../format";
import { FRESHNESS, freshnessOf } from "../freshness";
import { LATENESS, latenessOf, pathBearing, type ColorMode } from "../lateness";
import { useTripDetail } from "../useTripDetail";
import { BusPopup } from "./BusPopup";
import { useGhosts } from "./GhostTag";
import { isMetrorail, isTrain, markerHtml } from "./ModeIcon";
import { CLEAR_OF_CONTROLS } from "./popups";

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

/** How a vehicle is colored, by how late it is or by how old its position is. */
function dotOf(v: Vehicle, delayS: number | undefined, mode: ColorMode, serverNow: number) {
  const freshness = freshnessOf((serverNow - Date.parse(v.gps_ts)) / 1000);
  const byLateness = mode === "lateness";
  const { color, shape } =
    byLateness && v.trip_id !== null ? LATENESS[latenessOf(delayS)] : FRESHNESS[freshness];
  // In lateness mode an old position fades, so stale buses still stand out.
  return { color, shape, faded: byLateness && (freshness === "stale" || freshness === "lost") };
}

/** One vehicle on the map: an icon where it matters or there's room, a dot anywhere else. */
function BusMark({
  bus,
  route,
  dot,
  problem,
  open,
  view,
  layer,
  onTap,
  onOpen,
  onClose,
  children,
}: {
  bus: Vehicle;
  route?: Route;
  dot: ReturnType<typeof dotOf>;
  problem: GhostReason | null;
  open: boolean;
  view: ReturnType<typeof useView>;
  layer: Pick<Props, "taking" | "mine" | "numbered" | "oneRoute">;
  /** Set while tapping a bus means the rider is on it. */
  onTap?: () => void;
  onOpen: (popup: MapPopup) => void;
  onClose: () => void;
  /** Its popup, or nothing while tapping it means something else. */
  children: ReactNode;
}) {
  const inService = bus.trip_id !== null;
  const { taking, mine } = layer;
  const taken = !!taking?.has(bus.trip_id ?? "");
  const other = !!taking?.size && !taken;
  // Always shown as a bus, so its caution sign isn't taken for trouble on the road.
  const veryLate = problem === "late";
  const cross = !!problem && !veryLate;
  const train = isTrain(route?.route_type);
  // Metrorail stands out from the buses even on the whole-county map.
  const metrorail = isMetrorail(route?.route_type);
  const numbers = layer.numbered || view.zoom >= NUMBERED_ZOOM;
  const inView = open || view.bounds.contains([bus.lat, bus.lon]);
  const asIcon = veryLate || (!cross && !other && !!route && (numbers || metrorail));
  const eventHandlers = {
    ...(onTap && { click: onTap }),
    popupopen: (e: PopupEvent) => onOpen(e.popup),
    popupclose: onClose,
  };

  if (inService && asIcon && inView) {
    const isMine = mine === bus.trip_id;
    const label =
      route && numbers && !metrorail && !layer.oneRoute && !other ? markerName(route) : "";
    const extra = [
      dot.faded && "vehicle--faded",
      view.zoom >= CLOSE_ZOOM && "vehicle--close",
      // Solid, to tell the bus itself from the label on its line.
      taken && "vehicle--taking",
      isMine && "vehicle--close vehicle--mine",
    ]
      .filter(Boolean)
      .join(" ");
    const color = veryLate ? LATENESS.very_late.color : dot.color;
    return (
      <Marker
        position={[bus.lat, bus.lon]}
        icon={vehicleIcon(train, label, color, extra, veryLate)}
        zIndexOffset={isMine ? 300 : veryLate ? 200 : train ? 100 : 0}
        keyboard={false}
        eventHandlers={eventHandlers}
      >
        {children}
      </Marker>
    );
  }
  const shape = cross ? undefined : dot.shape;
  return (
    <CircleMarker
      key={cross ? "cross" : "dot"}
      center={[bus.lat, bus.lon]}
      radius={cross ? 12 : dotRadius(inService && !other ? 6 : 4, shape)}
      bubblingMouseEvents={false}
      pathOptions={{
        shape,
        color: "#ffffff",
        weight: 1.5,
        fillColor: cross ? "#fff" : dot.color,
        fillOpacity: !inService ? 0.45 : dot.faded ? 0.5 : 0.95,
      }}
      eventHandlers={eventHandlers}
    >
      {cross && (
        <Tooltip permanent direction="center" className="ghost-cross">
          ×
        </Tooltip>
      )}
      {children}
    </CircleMarker>
  );
}

export function BusLayer(props: Props) {
  const { vehicles, routes, serverNow, colorMode, delays, headings, clearSignal } = props;
  const stuck = useGhosts().notMoving;
  const [openId, setOpenId] = useState<string | null>(null);
  const view = useView();
  // A tap on the empty map closes the popup (Leaflet does that) and forgets the bus here.
  useEffect(() => setOpenId(null), [clearSignal]);
  const openBus = openId ? vehicles.find((v) => v.vehicle_id === openId) : undefined;
  const { detail, failed } = useTripDetail(openBus?.trip_id ?? null);
  // The popup grows once the trip's details arrive; bring its top back into view.
  const popupRef = useRef<MapPopup | null>(null);
  const fitPopup = () => popupRef.current?.update();
  const loadedTrip = detail?.trip_id;
  useEffect(() => {
    if (loadedTrip) fitPopup();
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
        const open = v.vehicle_id === openId;
        const inService = v.trip_id !== null;
        const route = v.route_id ? routes.get(v.route_id) : undefined;
        const delayS = delays[v.vehicle_id];
        const dot = dotOf(v, delayS, colorMode, serverNow);
        const issue = props.issues?.[v.vehicle_id];
        const problem = issue && issue.trip_id === v.trip_id ? issue.reason : null;
        const trip = open && detail?.trip_id === v.trip_id ? detail : null;
        const choosing = props.choosing && inService;
        return (
          <BusMark
            key={v.vehicle_id}
            bus={v}
            route={route}
            dot={dot}
            problem={problem}
            open={open}
            view={view}
            layer={props}
            onTap={choosing ? () => props.onBoard(v) : undefined}
            onOpen={(popup) => {
              popupRef.current = popup;
              setOpenId(v.vehicle_id);
            }}
            onClose={() => setOpenId((id) => (id === v.vehicle_id ? null : id))}
          >
            {!choosing && (
              <Popup {...CLEAR_OF_CONTROLS}>
                <BusPopup
                  bus={v}
                  route={route}
                  dot={dot}
                  delayS={delayS}
                  problem={problem}
                  stuck={stuck.has(v.trip_id ?? "")}
                  // No reported or observed direction yet: read it off the trip's path.
                  heading={
                    headings.get(v.vehicle_id) ??
                    (trip?.shape ? pathBearing(trip.shape.coordinates, v) : undefined)
                  }
                  trip={trip}
                  loading={inService && open && !trip ? (failed ? "failed" : "loading") : undefined}
                  clockOffsetMs={props.clockOffsetMs}
                  onSelectRoute={props.onSelectRoute}
                  onBoard={(toward) => props.onBoard(v, toward)}
                  onResize={fitPopup}
                />
              </Popup>
            )}
          </BusMark>
        );
      })}
    </>
  );
}
