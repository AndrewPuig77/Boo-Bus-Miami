import { IncidentLayer } from "./components/IncidentLayer";
import { tr } from "./language";
import { Follow, useFollowPath } from "./components/Follow";
import { canvas, type Map as LeafletMap } from "leaflet";
import { useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, Pane, TileLayer } from "react-leaflet";

import {
  clockTime,
  fetchBuses,
  fetchDelays,
  fetchRoutes,
  fetchShapes,
  tidyName,
  destination,
  toward,
  type LatLon,
  type RideLeg,
  type Vehicle,
  type VehicleDelays,
  type Route,
  type ShapeCollection,
} from "./api";
import { BusLayer } from "./components/BusLayer";
import { GhostContext } from "./components/GhostTag";
import { BusFocus } from "./components/BusFocus";
import { Guide, SharingButton } from "./components/Guide";
import { ShareRide } from "./components/ShareRide";
import { TripFinished } from "./components/TripFinished";
import { finished, guideSteps, withDelays } from "./guide";
import { progressOf } from "./share";
import { useHere } from "./useHere";
import { useShare } from "./useShare";
import { ghostsNow } from "./ghosts";
import { FallbackBanner } from "./components/FallbackBanner";
import { MapTap } from "./components/MapTap";
import { SavedPlaces, SavedStops, Stops } from "./components/Commuter";
import { NearMe, type LocationState } from "./components/NearMe";
import { Panel, type Page, type LegendItem } from "./components/Panel";
import { PlanLayer } from "./components/PlanLayer";
import { RouteBadge } from "./components/RouteBadge";
import { RouteShapes } from "./components/RouteShapes";
import { StatusBar } from "./components/StatusBar";
import { StopLayer } from "./components/StopLayer";
import { atTime, RideIcon } from "./components/TripChoice";
import { isTrain } from "./components/ModeIcon";
import { stopsLeft } from "./journey";
import { routeDirections, type RouteDirection } from "./routeDirections";
import { arrivalDelay, journeyKey, timing } from "./ranking";
import { TripPlanner } from "./components/TripPlanner";
import { FRESHNESS, FRESHNESS_ORDER, freshnessOf } from "./freshness";
import { LATENESS, LATENESS_ORDER, latenessOf, type ColorMode } from "./lateness";
import { load, save, useFavorites } from "./storage";
import { useHeadings } from "./useHeadings";
import { useLiveVehicles, useNow } from "./useLiveVehicles";
import { usePlanner } from "./usePlanner";
import { useServiceStatus } from "./useServiceStatus";

const MIAMI: [number, number] = [25.77, -80.25];
const START_ZOOM = 11;
// Bus dots are small; a canvas tolerance widens their click area so they're easy to tap.
const RENDERER = canvas({ tolerance: 8 });
const DELAYS_REFRESH_MS = 30_000;
// Narrow screens, and phones held sideways (short screens).
const PHONE = "(max-width: 600px), (max-height: 500px)";

function routeFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get("route");
}

/** Disruption warnings must stay visible in both map modes. */
function useDelays() {
  const [snapshot, setSnapshot] = useState<VehicleDelays | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      fetchDelays(controller.signal)
        .then(setSnapshot)
        .catch((err: unknown) => {
          if (!(err instanceof DOMException)) console.warn(err);
        });
    load();
    const timer = window.setInterval(load, DELAYS_REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, []);
  return snapshot;
}

function directionName(d: RouteDirection): string {
  if (d.headsign) return tr("to ", "hacia ") + destination(d.headsign).replace(/ via .*$/i, "");
  const ways = {
    north: tr("Northbound", "Hacia el norte"),
    south: tr("Southbound", "Hacia el sur"),
    east: tr("Eastbound", "Hacia el este"),
    west: tr("Westbound", "Hacia el oeste"),
  };
  return d.way ? ways[d.way] : tr("Direction ", "Dirección ") + (d.id + 1);
}

export default function App() {
  const { vehicles, connection, clockOffsetMs } = useLiveVehicles();
  const serverNow = useNow(5000) + clockOffsetMs;
  const service = useServiceStatus();
  const headings = useHeadings(vehicles);

  const [routes, setRoutes] = useState<Route[]>([]);
  // Only explicit route links (including notifications) filter the map on startup.
  const [selectedRouteId, setSelectedRouteId] = useState(() => routeFromUrl() ?? "");
  const [showOutOfService, setShowOutOfService] = useState(false);
  const [colorMode, setColorMode] = useState<ColorMode>(() =>
    load<ColorMode>("colorMode", "lateness"),
  );
  const [shapes, setShapes] = useState<ShapeCollection | null>(null);
  const [clearSignal, setClearSignal] = useState(0);
  const [incidents, showIncidents] = useState(() => load("incidents", true));
  const snapshot = useDelays();
  const delays = snapshot?.delays ?? {};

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
  const checkedSnapshot = useRef<string | null>(null);
  useEffect(() => {
    if (!snapshot || !plan || plan.savedAt || checkedSnapshot.current === snapshot.server_time)
      return;
    checkedSnapshot.current = snapshot.server_time;
    const affected = new Set(Object.values(snapshot.issues ?? {}).map((issue) => issue.trip_id));
    const stuck = new Set(Object.values(snapshot.not_moving ?? {}));
    if (
      plan.plan.options.some((o) =>
        o.legs.some(
          (l) =>
            l.type === "bus" &&
            (affected.has(l.trip_id) || (stuck.has(l.trip_id) && !l.live.not_moving)),
        ),
      )
    )
      planner.check();
  }, [snapshot, plan, planner]);
  // The trip one step at a time. Location moves it along; the buttons always work.
  const [stepIndex, setStepIndex] = useState<number | null>(null);
  const guiding = stepIndex !== null;
  const chosen = plan && planner.selected !== null ? plan.plan.options[planner.selected] : null;
  const planOption = useMemo(
    () => (chosen && guiding ? withDelays(chosen, vehicles.values(), delays) : chosen),
    [chosen, guiding, vehicles, snapshot],
  );
  useEffect(() => planner.hold(guiding), [guiding]);
  const planRides = useMemo(
    () => (planOption?.legs.filter((l) => l.type === "bus") ?? []) as RideLeg[],
    [planOption],
  );
  const planTripIds = useMemo(() => new Set(planRides.map((r) => r.trip_id)), [planRides]);
  const planRouteIds = useMemo(() => new Set(planRides.map((r) => r.route.route_id)), [planRides]);

  // On the bus already: how many stops until it's time to get off.
  const riding = planRides[0]?.on_board ? planRides[0] : undefined;
  const ridden = riding && [...vehicles.values()].find((v) => v.trip_id === riding.trip_id);
  const left =
    riding && plan?.plan.bus
      ? stopsLeft(plan.plan.bus.stops, riding.alight, ridden?.stop_id)
      : null;
  const countdown =
    riding && left !== null
      ? {
          left,
          name: riding.alight.name ? tidyName(riding.alight.name) : riding.alight.stop_id,
          at: atTime(riding.alight.at, riding),
        }
      : null;

  const [following, follow] = useState(false);
  const activeJourney = journeyKey(planOption);
  useEffect(() => follow(false), [activeJourney]);
  const currentRide = planRides.find(
    (r) => r.route_type === 3 && Date.parse(r.alight.at) + 1000 * arrivalDelay(r) > serverNow,
  );
  const followPath = useFollowPath(following ? currentRide?.trip_id : undefined);
  const tracked =
    following && connection === "live" && currentRide
      ? Array.from(vehicles.values()).find(
          (v) => v.trip_id === currentRide.trip_id && serverNow - Date.parse(v.gps_ts) < 180000,
        )
      : undefined;

  const steps = useMemo(
    () => (planOption && plan ? guideSteps(planOption, plan.from, plan.to) : []),
    [planOption, plan],
  );
  const guideStep = stepIndex === null ? null : (steps[stepIndex] ?? null);
  const [arrived, setArrived] = useState(false);
  const here = useHere(!!guideStep && !arrived);
  const awaited =
    guideStep?.kind === "board"
      ? [...vehicles.values()]
          .filter((v) => v.trip_id === guideStep.ride.trip_id)
          // Two can report the same trip when one replaces the other.
          .sort((a, b) => Date.parse(b.gps_ts) - Date.parse(a.gps_ts))[0]
      : undefined;
  const share = useShare(
    guideStep && planOption && activeJourney
      ? {
          ...progressOf(guideStep),
          ...(arrived && { phase: "arrived" as const }),
          arrive_at: new Date(timing(planOption).arrive).toISOString(),
          trip: activeJourney,
        }
      : null,
  );
  const [sharing, openShare] = useState(false);
  const sharedNow = !!share.trip && share.trip === activeJourney;
  const shareable =
    plan && chosen && planRides.length > 0 && !plan.savedAt
      ? {
          arrive_at: chosen.arrive_at,
          rides: planRides.flatMap(({ trip_id, board, alight }) =>
            board.sequence == null || alight.sequence == null
              ? []
              : {
                  trip_id,
                  board: board.sequence,
                  alight: alight.sequence,
                  board_at: board.at,
                  alight_at: alight.at,
                },
          ),
        }
      : null;
  const placeName = planner.to?.kind === "place" ? planner.to.name : undefined;
  const canShare = !!shareable && shareable.rides.length === planRides.length;
  // Leaving the guide: nobody should keep following a trip the rider dropped.
  const leaveGuide = () => {
    if (sharedNow) {
      if (arrived) share.forget();
      else share.stop();
    }
    openShare(false);
  };
  // Going back means the rider knows better: don't move that step along for them.
  const held = useRef<number | null>(null);
  useEffect(() => setStepIndex(null), [activeJourney]);
  useEffect(() => {
    if (!guiding) setArrived(false);
  }, [guiding]);
  useEffect(() => {
    if (!here || !guideStep || stepIndex === null) return;
    if (held.current === stepIndex) return;
    const line = guideStep.kind === "walk" ? [] : guideStep.ride.path;
    if (!finished(guideStep, here, line)) return;
    if (stepIndex < steps.length - 1) setStepIndex(stepIndex + 1);
    else setArrived(true);
  }, [here, guideStep, stepIndex, steps]);
  const goToStep = (index: number) => {
    held.current = stepIndex !== null && index < stepIndex ? index : null;
    setStepIndex(index);
  };
  const startGuide = () => {
    follow(false);
    held.current = null;
    setStepIndex(0);
    if (matchMedia(PHONE).matches) setPanelOpen(false);
  };
  const mine = !planOption && planner.from.kind === "bus" ? planner.from.trip_id : undefined;

  // A trip on the map replaces the chosen route; picking a route puts the trip away.
  useEffect(() => {
    if (planOption) setSelectedRouteId("");
  }, [planOption]);
  const selectRoute = (routeId: string) => {
    setSelectedRouteId(routeId);
    if (routeId) planner.setSelected(null);
  };

  // Back to how the app opens: no trip, no route, the whole map.
  const map = useRef<LeafletMap>(null);
  const [resets, setResets] = useState(0);
  const reset = () => {
    leaveGuide();
    follow(false);
    planner.setPicking(null);
    planner.setTo(null);
    planner.setFrom({ kind: "me" });
    setSelectedRouteId("");
    setClearSignal((n) => n + 1);
    setResets((n) => n + 1);
    setPage("Map");
    if (matchMedia(PHONE).matches) setPanelOpen(false);
    map.current?.closePopup();
    map.current?.setView(MIAMI, START_ZOOM);
  };
  const busy = !!(planOption || planner.to || selectedRouteId || following);
  const escape = useRef(() => {});
  escape.current = () => {
    if (planner.picking) {
      planner.setPicking(null);
      setPage("Plan");
      setPanelOpen(true);
    } else reset();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const field = e.target instanceof HTMLElement && e.target.closest("input, select, textarea");
      // The first press leaves a box being typed in; the next one resets.
      if (field) (field as HTMLElement).blur();
      else escape.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // "I'm on this bus": the trip starts from it, wherever it was chosen.
  const [editingFrom, setEditingFrom] = useState(false);
  // The map shows the bus chosen, so the rider can check it's theirs.
  const [busAt, setBusAt] = useState<LatLon | null>(null);
  const [halfSignal, setHalfSignal] = useState(0);
  const board = async (v: Vehicle, heading?: string) => {
    if (!v.trip_id) return;
    planner.setPicking(null);
    setSelectedRouteId("");
    setBusAt({ lat: v.lat, lon: v.lon });
    setHalfSignal((n) => n + 1);
    map.current?.closePopup();
    // Saying which way it's going lets the rider check it's the right one.
    if (!heading) {
      const [about] = await fetchBuses([v.trip_id]).catch(() => []);
      heading = about && toward(about);
    }
    const route = routesById.get(v.route_id ?? "");
    planner.setFrom({
      kind: "bus",
      trip_id: v.trip_id,
      route: {
        route_id: v.route_id ?? "",
        short_name: route?.short_name ?? null,
        route_type: route?.route_type ?? 3,
      },
      toward: heading || undefined,
      lat: v.lat,
      lon: v.lon,
    });
    setPage("Plan");
    setPanelOpen(true);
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

  // A linked route that no longer exists would show an empty map.
  useEffect(() => {
    if (routes.length && selectedRouteId && !routes.some((r) => r.route_id === selectedRouteId)) {
      setSelectedRouteId("");
    }
  }, [routes, selectedRouteId]);

  // Keep route selections shareable and reversible with the browser's Back button.
  useEffect(() => {
    const url = new URL(window.location.href);
    if ((url.searchParams.get("route") ?? "") !== selectedRouteId) {
      if (selectedRouteId) url.searchParams.set("route", selectedRouteId);
      else url.searchParams.delete("route");
      window.history.pushState(null, "", url);
    }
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
  // Browsing a route: both ways until the rider picks one.
  const [direction, setDirection] = useState<number | null>(null);
  useEffect(() => setDirection(null), [selectedRouteId]);
  const directions = useMemo(
    () => (shapes ? routeDirections(shapes, isTrain(selectedRoute?.route_type)) : []),
    [shapes, selectedRoute],
  );
  const oneWay =
    directions.length === 1 ? directions[0] : directions.find((d) => d.id === direction);

  const shown = useMemo(
    () =>
      [...vehicles.values()].filter(
        (v) =>
          (showOutOfService || v.trip_id !== null) &&
          (planRouteIds.size
            ? v.route_id !== null && planRouteIds.has(v.route_id)
            : !selectedRouteId ||
              (v.route_id === selectedRouteId &&
                (direction === null || v.direction_id === null || v.direction_id === direction))),
      ),
    [vehicles, showOutOfService, selectedRouteId, planRouteIds, direction],
  );

  const ghosts = useMemo(
    () => ghostsNow(vehicles.values(), snapshot, serverNow),
    [vehicles, snapshot, serverNow],
  );
  const marks = new Set(shown.map((v) => ghosts.byTrip.get(v.trip_id ?? "")));

  // Buses in service on each route right now, for the route picker.
  const allVehicles = useMemo(() => [...vehicles.values()], [vehicles]);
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
    <GhostContext.Provider value={ghosts}>
      <div
        className={`app ${planner.picking ? "app--picking" : ""} ${planOption ? "app--trip" : ""}`}
      >
        <MapContainer
          center={MIAMI}
          zoom={START_ZOOM}
          ref={map}
          preferCanvas
          renderer={RENDERER}
          className="map"
          zoomControl={false}
        >
          {/* OpenStreetMap's own tiles: no key, attribution required, fine for light use.
            Busier sites should move to a dedicated tile provider. */}
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · <a href="https://www.openstreetmap.org/fixthemap">Fix the map</a>'
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
            maxZoom={19}
          />
          {shapes && selectedRoute && (
            <RouteShapes
              shapes={shapes}
              color={`#${selectedRoute.color ?? "334155"}`}
              direction={direction}
              arrows={oneWay?.line}
            />
          )}
          {selectedRoute && (
            <StopLayer
              routeId={selectedRoute.route_id}
              color={`#${selectedRoute.color ?? "334155"}`}
              direction={direction}
            />
          )}
          {incidents && !planner.picking && <IncidentLayer now={serverNow} />}
          <Pane name="follow-route" style={{ zIndex: 390, pointerEvents: "none" }} />
          <BusLayer
            vehicles={shown}
            routes={routesById}
            serverNow={serverNow}
            clockOffsetMs={clockOffsetMs}
            onSelectRoute={(id) => {
              selectRoute(id);
              setPage("Reports");
              setPanelOpen(true);
            }}
            taking={mine ? new Set([mine]) : planTripIds}
            mine={mine}
            oneRoute={!!selectedRouteId}
            numbered={planRouteIds.size > 0 || !!selectedRouteId || !!mine}
            colorMode={colorMode}
            delays={delays}
            issues={snapshot?.issues}
            headings={headings}
            clearSignal={clearSignal}
            onBoard={board}
            choosing={planner.picking === "from" || editingFrom}
          />
          {plan && planOption && (
            <PlanLayer
              from={plan.from}
              to={plan.to}
              option={planOption}
              fitSignal={fitSignal}
              followPath={followPath}
              step={guideStep}
              bus={awaited}
              here={here}
            />
          )}
          <BusFocus at={busAt} />
          <Follow vehicle={tracked} />
          <NearMe
            routes={routesById}
            state={location}
            setState={setLocation}
            request={request}
            pace={planner.preferences.pace}
          />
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

        {busy && !planner.picking && (
          <div className="map-actions">
            <button className="map-exit" onClick={reset}>
              ✕{" "}
              {planner.to
                ? tr("Exit trip", "Salir del viaje")
                : tr("Exit route", "Salir de la ruta")}
            </button>
            {selectedRoute && directions.length > 1 && (
              <div
                className="ways"
                role="group"
                aria-label={tr("Which direction?", "¿En qué dirección?")}
              >
                {directions.map((d) => (
                  <button
                    key={d.id}
                    aria-pressed={direction === d.id}
                    onClick={() => setDirection(direction === d.id ? null : d.id)}
                  >
                    {directionName(d)}
                  </button>
                ))}
              </div>
            )}
            {following && (
              <button className="follow" onClick={() => follow(false)}>
                {tracked
                  ? tr("Following your bus", "Siguiendo tu autobús")
                  : currentRide
                    ? tr("Waiting for GPS", "Esperando señal GPS")
                    : tr("Trip ended", "Viaje terminado")}{" "}
                {followPath?.approximate &&
                  (followPath.points.length >= 2
                    ? tr("· Approximate path ", "· Recorrido aproximado ")
                    : tr("· Full route unavailable ", "· Recorrido no disponible "))}
                {tr("· Stop", "· Detener")}
              </button>
            )}
          </div>
        )}
        {(share.link || share.stopping) && !guideStep && (
          <div className="sharing-spot">
            <SharingButton share={share} onClick={() => openShare(true)} />
          </div>
        )}
        {sharing && (
          <ShareRide
            share={share}
            trip={canShare ? shareable : null}
            to={plan && planner.to ? { ...plan.to, name: placeName } : null}
            onClose={() => openShare(false)}
          />
        )}
        {planOption &&
          (guideStep && arrived ? (
            <TripFinished
              hidden={!!planner.picking || (mobile && panelOpen)}
              place={placeName}
              shared={sharedNow}
              onDone={reset}
              onBack={() => {
                // The rider knows better than the GPS: wait for them to say it.
                held.current = stepIndex;
                setArrived(false);
              }}
            />
          ) : guideStep && stepIndex !== null ? (
            <Guide
              hidden={!!planner.picking || (mobile && panelOpen)}
              pace={planner.preferences.pace}
              steps={steps}
              index={stepIndex}
              now={serverNow}
              bus={awaited}
              arrive={timing(planOption).arrive}
              stopsLeft={
                guideStep.kind === "ride" && guideStep.ride.on_board ? countdown?.left : undefined
              }
              onStep={goToStep}
              onEnd={() => {
                leaveGuide();
                setStepIndex(null);
              }}
              onArrive={() => setArrived(true)}
              share={share}
              onShare={canShare || share.link ? () => openShare(true) : undefined}
            />
          ) : (
            !following &&
            !planner.picking &&
            (!mobile || !panelOpen) && (
              <button type="button" className="guide-start" onClick={startGuide}>
                {tr("Start trip guide", "Empezar guía")}
              </button>
            )
          ))}
        <Panel
          mobile={mobile}
          page={page}
          navigate={(next) => {
            setPage(next);
            if (next === "Stops" && location.kind === "idle") locate((n) => n + 1);
          }}
          stops={
            <Stops
              pace={planner.preferences.pace}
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
              <SavedPlaces />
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
          incidents={incidents}
          onIncidents={(enabled) => {
            showIncidents(enabled);
            save("incidents", enabled);
          }}
          colorMode={colorMode}
          onColorMode={setColorMode}
          legend={legend}
          expanded={panelOpen}
          halfSignal={halfSignal}
          onExpanded={setPanelOpen}
          planner={
            <TripPlanner
              planner={planner}
              key={resets}
              onReset={reset}
              onEditingFrom={setEditingFrom}
              buses={{
                vehicles: allVehicles,
                routes: routesById,
                serverNow,
                onChoose: (v, info) => board(v, info && toward(info)),
              }}
              onGuide={startGuide}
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
              countdown && !guideStep ? (
                <span className="countdown">
                  <strong>
                    {countdown.left === 1
                      ? tr("Get off at the next stop", "Baja en la próxima parada")
                      : tr(
                          `Get off in ${countdown.left} stops`,
                          `Baja en ${countdown.left} paradas`,
                        )}
                  </strong>
                  <span>
                    {countdown.name} · {countdown.at}
                  </span>
                </span>
              ) : (
                <span className="panel__trip">
                  {planRides.map((r) => (
                    <RideIcon key={r.trip_id} leg={r} />
                  ))}
                  <span>
                    {tr("arrive", "llegada")}{" "}
                    {clockTime(new Date(timing(planOption).arrive).toISOString())}
                  </span>
                </span>
              )
            ) : undefined
          }
        />
        {planner.picking && (
          <div className="pick-banner" role="status">
            <span>
              {planner.picking === "from"
                ? tr(
                    "Tap where you're starting, or tap the bus you're on",
                    "Toca tu origen, o toca el autobús en el que vas",
                  )
                : tr(
                    "Tap the map to set where you're going",
                    "Toca el mapa para elegir tu destino",
                  )}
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
          clockOffsetMs={clockOffsetMs}
          shown={shown.length}
          legend={legend}
          problems={marks.has("stopped") || marks.has("unconfirmed")}
          veryLate={marks.has("late")}
        />
      </div>
    </GhostContext.Provider>
  );
}
