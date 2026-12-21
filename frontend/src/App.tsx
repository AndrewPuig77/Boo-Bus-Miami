import { tr } from "./language";
import { Follow } from "./components/Follow";
import { canvas } from "leaflet";
import { useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, TileLayer } from "react-leaflet";

import {
  clockTime,
  fetchDelays,
  fetchRoutes,
  fetchShapes,
  type RideLeg,
  type Route,
  type ShapeCollection,
} from "./api";
import { BusLayer } from "./components/BusLayer";
import { FallbackBanner } from "./components/FallbackBanner";
import { MapTap } from "./components/MapTap";
import { SavedStops, Stops } from "./components/Commuter";
import { NearMe, type LocationState } from "./components/NearMe";
import { Panel, type Page, type LegendItem } from "./components/Panel";
import { PlanLayer } from "./components/PlanLayer";
import { RouteBadge } from "./components/RouteBadge";
import { RouteShapes } from "./components/RouteShapes";
import { StatusBar } from "./components/StatusBar";
import { StopLayer } from "./components/StopLayer";
import { rideBadgeRoute, TripPlanner } from "./components/TripPlanner";
import { FRESHNESS, FRESHNESS_ORDER, freshnessOf } from "./freshness";
import { LATENESS, LATENESS_ORDER, latenessOf, type ColorMode } from "./lateness";
import { load, save, useFavorites } from "./storage";
import { useHeadings } from "./useHeadings";
import { useLiveVehicles, useNow } from "./useLiveVehicles";
import { usePlanner } from "./usePlanner";
import { useServiceStatus } from "./useServiceStatus";

const MIAMI: [number, number] = [25.77, -80.25];
// Bus dots are small; a canvas tolerance widens their click area so they're easy to tap.
const RENDERER = canvas({ tolerance: 8 });
const DELAYS_REFRESH_MS = 30_000;
// Narrow screens, and phones held sideways (short screens).
const PHONE = "(max-width: 600px), (max-height: 500px)";

function routeFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get("route");
}

/** Live lateness per bus, polled only while the map is colored by it. */
function useDelays(enabled: boolean): Record<string, number> {
  const [delays, setDelays] = useState<Record<string, number>>({});
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const load = () =>
      fetchDelays(controller.signal)
        .then((d) => setDelays(d.delays))
        .catch((err: unknown) => {
          if (!(err instanceof DOMException)) console.warn(err);
        });
    load();
    const timer = window.setInterval(load, DELAYS_REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [enabled]);
  return delays;
}

export default function App() {
  const { vehicles, connection, clockOffsetMs } = useLiveVehicles();
  const serverNow = useNow(5000) + clockOffsetMs;
  const service = useServiceStatus();
  const headings = useHeadings(vehicles);

  const [routes, setRoutes] = useState<Route[]>([]);
  // A link or notification opens /?route=<id>; otherwise pick up where this browser left off.
  const [selectedRouteId, setSelectedRouteId] = useState(
    () => routeFromUrl() ?? load<string>("route", ""),
  );
  const [showOutOfService, setShowOutOfService] = useState(false);
  const [colorMode, setColorMode] = useState<ColorMode>(() =>
    load<ColorMode>("colorMode", "lateness"),
  );
  const [shapes, setShapes] = useState<ShapeCollection | null>(null);
  const [clearSignal, setClearSignal] = useState(0);
  const delays = useDelays(colorMode === "lateness");

  const [nearbyStart, setNearbyStart] = useState(() => load("nearbyStart", false));
  const startAtStops = useRef(nearbyStart && matchMedia(PHONE).matches && !routeFromUrl()).current;
  // Opening a shared route always takes precedence over a nearby preference.
  const [panelOpen, setPanelOpen] = useState(() =>
    window.matchMedia(PHONE).matches ? startAtStops : load<boolean>("panelOpen", true),
  );

  const [mobile, setMobile] = useState(() => matchMedia(PHONE).matches);
  useEffect(() => {
    if (!mobile) save("panelOpen", panelOpen);
  }, [mobile, panelOpen]);
  const [page, setPage] = useState<Page>(startAtStops ? "Stops" : "Map");
  const [location, setLocation] = useState<LocationState>({ kind: "idle" });
  const [request, locate] = useState(startAtStops ? 1 : 0);
  const [favorites] = useFavorites();
  useEffect(() => {
    const query = matchMedia(PHONE);
    const update = () => setMobile(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const planner = usePlanner();
  const [fitSignal, setFitSignal] = useState(0);
  const plan = planner.state.status === "done" ? planner.state : null;
  const planOption = plan && planner.selected !== null ? plan.plan.options[planner.selected] : null;
  const planRides = useMemo(
    () => (planOption?.legs.filter((l) => l.type === "bus") ?? []) as RideLeg[],
    [planOption],
  );
  const planRouteIds = useMemo(() => new Set(planRides.map((r) => r.route.route_id)), [planRides]);

  const [following, follow] = useState(false);
  useEffect(() => follow(false), [planOption]);
  const currentRide = planRides.find(
    (r) => r.route_type === 3 && Date.parse(r.alight.at) > serverNow,
  );
  const tracked =
    following && connection === "live" && currentRide
      ? Array.from(vehicles.values()).find(
          (v) => v.trip_id === currentRide.trip_id && serverNow - Date.parse(v.gps_ts) < 180000,
        )
      : undefined;

  // A trip on the map replaces the chosen route; picking a route puts the trip away.
  useEffect(() => {
    if (planOption) setSelectedRouteId("");
  }, [planOption]);
  const selectRoute = (routeId: string) => {
    setSelectedRouteId(routeId);
    if (routeId) planner.setSelected(null);
  };

  // Choosing a point on the map: get the panel out of the way until it's chosen.
  useEffect(() => {
    if (planner.picking) setPanelOpen(false);
  }, [planner.picking]);

  useEffect(() => {
    const controller = new AbortController();
    let retry: number | undefined;
    const refresh = () => {
      clearTimeout(retry);
      fetchRoutes(controller.signal)
        .then(setRoutes)
        .catch(() => {
          if (!controller.signal.aborted) retry = window.setTimeout(refresh, 30000);
        });
    };
    refresh();
    window.addEventListener("online", refresh);
    return () => {
      clearTimeout(retry);
      controller.abort();
      window.removeEventListener("online", refresh);
    };
  }, []);

  // A remembered or linked route that no longer exists would show an empty map.
  useEffect(() => {
    if (routes.length && selectedRouteId && !routes.some((r) => r.route_id === selectedRouteId)) {
      setSelectedRouteId("");
    }
  }, [routes, selectedRouteId]);

  // Keep the address bar and this browser's memory in step with the chosen route, so the
  // link can be shared and the back button undoes a pick.
  const firstSync = useRef(true);
  useEffect(() => {
    save("route", selectedRouteId);
    const url = new URL(window.location.href);
    if ((url.searchParams.get("route") ?? "") !== selectedRouteId) {
      if (selectedRouteId) url.searchParams.set("route", selectedRouteId);
      else url.searchParams.delete("route");
      if (firstSync.current) window.history.replaceState(null, "", url);
      else window.history.pushState(null, "", url);
    }
    firstSync.current = false;
  }, [selectedRouteId]);

  useEffect(() => {
    const onPop = () => setSelectedRouteId(routeFromUrl() ?? "");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => save("colorMode", colorMode), [colorMode]);

  useEffect(() => {
    setShapes(null);
    if (!selectedRouteId) return;
    const controller = new AbortController();
    fetchShapes(selectedRouteId, controller.signal).then(setShapes).catch(console.warn);
    return () => controller.abort();
  }, [selectedRouteId]);

  const routesById = useMemo(() => new Map(routes.map((r) => [r.route_id, r])), [routes]);
  const selectedRoute = routesById.get(selectedRouteId);

  const shown = useMemo(
    () =>
      [...vehicles.values()].filter(
        (v) =>
          (showOutOfService || v.trip_id !== null) &&
          (planRouteIds.size
            ? v.route_id !== null && planRouteIds.has(v.route_id)
            : !selectedRouteId || v.route_id === selectedRouteId),
      ),
    [vehicles, showOutOfService, selectedRouteId, planRouteIds],
  );

  // Buses in service on each route right now, for the route picker.
  const activeByRoute = useMemo(() => {
    const m = new Map<string, number>();
    for (const v of vehicles.values()) {
      if (v.trip_id !== null && v.route_id) m.set(v.route_id, (m.get(v.route_id) ?? 0) + 1);
    }
    return m;
  }, [vehicles]);

  const legend: LegendItem[] = useMemo(() => {
    if (colorMode === "lateness") {
      const c = Object.fromEntries(LATENESS_ORDER.map((k) => [k, 0]));
      for (const v of shown) if (v.trip_id !== null) c[latenessOf(delays[v.vehicle_id])]++;
      return LATENESS_ORDER.map((k) => ({ key: k, ...LATENESS[k], count: c[k] }));
    }
    const c = Object.fromEntries(FRESHNESS_ORDER.map((k) => [k, 0]));
    for (const v of shown) c[freshnessOf((serverNow - Date.parse(v.gps_ts)) / 1000)]++;
    return FRESHNESS_ORDER.map((k) => ({
      key: k,
      label: FRESHNESS[k].label,
      short: FRESHNESS[k].label,
      color: FRESHNESS[k].color,
      count: c[k],
    }));
  }, [colorMode, shown, delays, serverNow]);

  return (
    <div className={`app ${planner.picking ? "app--picking" : ""}`}>
      <MapContainer
        center={MIAMI}
        zoom={11}
        preferCanvas
        renderer={RENDERER}
        className="map"
        zoomControl={false}
      >
        {/* OpenStreetMap's own tiles: no key, attribution required, fine for light use.
            Busier sites should move to a dedicated tile provider. */}
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          maxZoom={19}
        />
        {shapes && selectedRoute && (
          <RouteShapes shapes={shapes} color={`#${selectedRoute.color ?? "334155"}`} />
        )}
        {selectedRoute && (
          <StopLayer
            routeId={selectedRoute.route_id}
            color={`#${selectedRoute.color ?? "334155"}`}
          />
        )}
        <BusLayer
          vehicles={shown}
          routes={routesById}
          serverNow={serverNow}
          onSelectRoute={(id) => {
            selectRoute(id);
            setPage("Reports");
            setPanelOpen(true);
          }}
          colorMode={colorMode}
          delays={delays}
          headings={headings}
          clearSignal={clearSignal}
        />
        {plan && (
          <PlanLayer from={plan.from} to={plan.to} option={planOption} fitSignal={fitSignal} />
        )}
        <Follow vehicle={tracked} />
        <NearMe routes={routesById} state={location} setState={setLocation} request={request} />
        {/* First tap closes an open bus or stop; the next one leaves the route. */}
        <MapTap
          onClosePopup={() => setClearSignal((n) => n + 1)}
          onEmptyTap={(at) => {
            if (planner.picking) {
              const point = { kind: "pin" as const, lat: at.lat, lon: at.lng };
              if (planner.picking === "from") planner.setFrom(point);
              else planner.setTo(point);
              planner.setPicking(null);
              setPage("Plan");
              setPanelOpen(true);
              return;
            }
            setClearSignal((n) => n + 1);
            setSelectedRouteId("");
          }}
        />
      </MapContainer>

      {following && !planner.picking && (
        <button className="follow" onClick={() => follow(false)}>
          {tracked
            ? tr("Following your bus", "Siguiendo tu autobús")
            : currentRide
              ? tr("Waiting for GPS", "Esperando señal GPS")
              : tr("Trip ended", "Viaje terminado")}{" "}
          {tr("· Stop", "· Detener")}
        </button>
      )}
      <Panel
        mobile={mobile}
        page={page}
        navigate={(next) => {
          setPage(next);
          if (next === "Stops" && location.kind === "idle") locate((n) => n + 1);
        }}
        stops={
          <Stops
            routeId={selectedRouteId}
            nearby={location.kind === "found" ? location.stops : []}
            message={
              location.kind === "error"
                ? location.message
                : location.kind === "locating"
                  ? tr("Finding you…", "Buscando tu ubicación…")
                  : location.kind === "found" && !location.stops.length
                    ? tr(
                        "No bus stops within a 10-minute walk.",
                        "No hay paradas a 10 minutos a pie.",
                      )
                    : ""
            }
            locate={() => locate((n) => n + 1)}
          />
        }
        saved={
          <section>
            <label className="check">
              <input
                type="checkbox"
                checked={nearbyStart}
                onChange={(e) => {
                  setNearbyStart(e.target.checked);
                  save("nearbyStart", e.target.checked);
                }}
              />
              {tr(
                "Open nearby arrivals on my phone at launch",
                "Mostrar llegadas cercanas al abrir en el móvil",
              )}
            </label>
            <SavedStops />
            <h3>{tr("Favorite routes", "Rutas favoritas")}</h3>
            {!favorites.length && (
              <p>
                {tr(
                  "Choose a route and tap the star to save it.",
                  "Elige una ruta y toca la estrella para guardarla.",
                )}
              </p>
            )}
            {routes
              .filter((r) => favorites.includes(r.route_id))
              .map((r) => (
                <button
                  className="saved-row"
                  key={r.route_id}
                  onClick={() => {
                    selectRoute(r.route_id);
                    setPage("Map");
                    setPanelOpen(false);
                  }}
                >
                  <RouteBadge route={r} /> {r.long_name}
                </button>
              ))}
          </section>
        }
        routes={routes}
        activeByRoute={activeByRoute}
        selectedRouteId={selectedRouteId}
        onSelectRoute={selectRoute}
        showOutOfService={showOutOfService}
        onShowOutOfService={setShowOutOfService}
        colorMode={colorMode}
        onColorMode={setColorMode}
        legend={legend}
        expanded={panelOpen}
        onExpanded={setPanelOpen}
        planner={
          <TripPlanner
            planner={planner}
            onFollow={() => {
              follow(true);
              setPanelOpen(false);
            }}
            onShowOnMap={() => {
              if (window.matchMedia(PHONE).matches) setPanelOpen(false);
              setFitSignal((n) => n + 1);
            }}
          />
        }
        summary={
          planOption ? (
            <span className="panel__trip">
              {planRides.map((r) => (
                <RouteBadge key={r.trip_id} route={rideBadgeRoute(r)} />
              ))}
              <span>
                {tr("arrive", "llegada")} {clockTime(planOption.arrive_at)}
              </span>
            </span>
          ) : undefined
        }
      />
      {planner.picking && (
        <div className="pick-banner" role="status">
          <span>
            {tr("Tap the map to set", "Toca el mapa para elegir")}{" "}
            {planner.picking === "from"
              ? tr("where you're starting", "tu origen")
              : tr("where you're going", "tu destino")}
          </span>
          <button
            type="button"
            onClick={() => {
              planner.setPicking(null);
              setPage("Plan");
              setPanelOpen(true);
            }}
          >
            {tr("Cancel", "Cancelar")}
          </button>
        </div>
      )}
      <FallbackBanner
        mode={service.mode}
        unreachable={service.unreachable}
        routeSelected={!!selectedRoute}
      />
      <StatusBar
        service={service}
        connection={connection}
        serverNow={serverNow}
        shown={shown.length}
        legend={legend}
      />
    </div>
  );
}
