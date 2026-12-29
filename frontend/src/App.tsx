import type { Map as LeafletMap } from "leaflet";
import { useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, Pane, TileLayer } from "react-leaflet";

import { fetchBuses, type LatLon, type Vehicle } from "./api";
import { BusFocus } from "./components/BusFocus";
import { BusLayer } from "./components/BusLayer";
import type { Page } from "./components/Dock";
import { FallbackBanner } from "./components/FallbackBanner";
import { Follow } from "./components/Follow";
import { GhostContext } from "./components/GhostTag";
import { Guide, SharingButton } from "./components/Guide";
import { IncidentLayer } from "./components/IncidentLayer";
import { MapActions } from "./components/MapActions";
import { MapTap } from "./components/MapTap";
import { NearMe, type LocationState } from "./components/NearMe";
import { Panel } from "./components/Panel";
import { PickBanner } from "./components/PickBanner";
import { PlanLayer } from "./components/PlanLayer";
import { RouteShapes } from "./components/RouteShapes";
import { RouteWays } from "./components/RouteWays";
import { SavedPage } from "./components/SavedPage";
import { ShareRide } from "./components/ShareRide";
import { StatusBar } from "./components/StatusBar";
import { StopLayer } from "./components/StopLayer";
import { Stops } from "./components/Stops";
import { GetOffBar, stopsToGo, TripBar } from "./components/TripBar";
import { TripFinished } from "./components/TripFinished";
import { TripPlanner } from "./components/TripPlanner";
import { dotCanvas } from "./dots";
import { toward } from "./format";
import { ghostsNow } from "./ghosts";
import { tr } from "./language";
import type { ColorMode } from "./lateness";
import { legendFor } from "./legend";
import { timing } from "./ranking";
import { progressOf } from "./share";
import { load, save } from "./storage";
import { useEscape } from "./useEscape";
import { useFollowBus } from "./useFollowBus";
import { useHeadings } from "./useHeadings";
import { useLiveVehicles, useNow } from "./useLiveVehicles";
import { useDelays, useRoutes } from "./useNetwork";
import { isPhone, usePhone } from "./usePhone";
import { usePlanner, useRecheck } from "./usePlanner";
import { routeFromUrl, useRouteChoice } from "./useRouteChoice";
import { useServiceStatus } from "./useServiceStatus";
import { shareable, useShare } from "./useShare";
import { useTripGuide } from "./useTripGuide";

const MIAMI: [number, number] = [25.77, -80.25];
const START_ZOOM = 11;
// Bus dots are small; a canvas tolerance widens their click area so they're easy to tap.
const RENDERER = dotCanvas({ tolerance: 8 });

export default function App() {
  // What's happening on the road.
  const { vehicles, connection, clockOffsetMs, fetchedAt } = useLiveVehicles();
  const serverNow = useNow(5000) + clockOffsetMs;
  const service = useServiceStatus();
  const headings = useHeadings(vehicles);
  const snapshot = useDelays();
  const delays = snapshot?.delays ?? {};
  const ghosts = useMemo(
    () => ghostsNow(vehicles.values(), snapshot, serverNow),
    [vehicles, snapshot, serverNow],
  );

  // What the rider likes to see.
  const [showOutOfService, setShowOutOfService] = useState(false);
  const [colorMode, setColorMode] = useState<ColorMode>(() =>
    load<ColorMode>("colorMode", "lateness"),
  );
  useEffect(() => save("colorMode", colorMode), [colorMode]);
  const [incidents, showIncidents] = useState(() => load("incidents", true));
  const [nearbyStart, setNearbyStart] = useState(() => load("nearbyStart", false));

  // The panel and its pages.
  const mobile = usePhone();
  // Opening a shared route always takes precedence over a nearby preference.
  const startAtStops = useRef(nearbyStart && isPhone() && !routeFromUrl()).current;
  const [panelOpen, setPanelOpen] = useState(() =>
    isPhone() ? startAtStops : load<boolean>("panelOpen", true),
  );
  useEffect(() => {
    if (!mobile) save("panelOpen", panelOpen);
  }, [mobile, panelOpen]);
  const [page, setPage] = useState<Page>(startAtStops ? "Stops" : "Map");
  const openPage = (next: Page) => {
    setPage(next);
    setPanelOpen(true);
  };
  const showMap = () => {
    if (isPhone()) setPanelOpen(false);
  };
  const [location, setLocation] = useState<LocationState>({ kind: "idle" });
  const [locateRequest, locate] = useState(startAtStops ? 1 : 0);

  const routes = useRoutes();
  const browsed = useRouteChoice(routes);
  const planner = usePlanner();
  const plan = planner.state.status === "done" ? planner.state : null;
  useRecheck(planner, plan, snapshot);
  const guide = useTripGuide(planner, plan, vehicles, snapshot);
  const { option: planOption, step: guideStep } = guide;
  const followed = useFollowBus(guide.rides, guide.journey, vehicles, connection, serverNow);
  const [firstRide] = guide.rides;
  const stopsLeft = stopsToGo(firstRide, plan?.plan.bus, vehicles);
  const planTripIds = useMemo(() => new Set(guide.rides.map((r) => r.trip_id)), [guide.rides]);
  const planRouteIds = useMemo(
    () => new Set(guide.rides.map((r) => r.route.route_id)),
    [guide.rides],
  );
  const [fitSignal, setFitSignal] = useState(0);

  const share = useShare(
    guideStep && planOption && guide.journey
      ? {
          ...progressOf(guideStep),
          ...(guide.arrived && { phase: "arrived" as const }),
          arrive_at: new Date(timing(planOption).arrive).toISOString(),
          trip: guide.journey,
        }
      : null,
  );
  const [sharing, openShare] = useState(false);
  const sharedNow = !!share.trip && share.trip === guide.journey;
  const toShare =
    plan && guide.chosen && !plan.savedAt ? shareable(guide.chosen, guide.rides) : null;
  const placeName = planner.to?.kind === "place" ? planner.to.name : undefined;

  // Leaving the guide: nobody should keep following a trip the rider dropped.
  const leaveGuide = () => {
    if (sharedNow) {
      if (guide.arrived) share.forget();
      else share.stop();
    }
    openShare(false);
  };
  const startGuide = () => {
    followed.follow(false);
    guide.start();
    showMap();
  };

  // A trip on the map replaces the chosen route; picking a route puts the trip away.
  useEffect(() => {
    if (planOption) browsed.choose("");
  }, [planOption]);
  const selectRoute = (routeId: string) => {
    browsed.choose(routeId);
    if (routeId) planner.setSelected(null);
  };

  // Choosing a point on the map: get the panel out of the way until it's chosen.
  useEffect(() => {
    if (planner.picking) setPanelOpen(false);
  }, [planner.picking]);
  const stopPicking = () => {
    planner.setPicking(null);
    openPage("Plan");
  };

  // Back to how the app opens: no trip, no route, the whole map.
  const map = useRef<LeafletMap>(null);
  const [clearSignal, setClearSignal] = useState(0);
  const closePopups = () => setClearSignal((n) => n + 1);
  const [resets, setResets] = useState(0);
  const reset = () => {
    leaveGuide();
    followed.follow(false);
    planner.setPicking(null);
    planner.setTo(null);
    planner.setFrom({ kind: "me" });
    browsed.choose("");
    closePopups();
    setResets((n) => n + 1);
    setPage("Map");
    showMap();
    map.current?.closePopup();
    map.current?.setView(MIAMI, START_ZOOM);
  };
  useEscape(() => (planner.picking ? stopPicking() : reset()));

  // First tap closes an open bus or stop; the next one leaves the route.
  const tapMap = (at: { lat: number; lng: number }) => {
    if (!planner.picking) {
      closePopups();
      browsed.choose("");
      return;
    }
    const point = { kind: "pin" as const, lat: at.lat, lon: at.lng };
    if (planner.picking === "from") planner.setFrom(point);
    else planner.setTo(point);
    stopPicking();
  };

  // "I'm on this bus": the trip starts from it, wherever it was chosen.
  const [editingFrom, setEditingFrom] = useState(false);
  // The map shows the bus chosen, so the rider can check it's theirs.
  const [busAt, setBusAt] = useState<LatLon | null>(null);
  const [halfSignal, setHalfSignal] = useState(0);
  const board = async (v: Vehicle, heading?: string) => {
    if (!v.trip_id) return;
    planner.setPicking(null);
    browsed.choose("");
    setBusAt({ lat: v.lat, lon: v.lon });
    setHalfSignal((n) => n + 1);
    map.current?.closePopup();
    // Saying which way it's going lets the rider check it's the right one.
    if (!heading) {
      const [about] = await fetchBuses([v.trip_id]).catch(() => []);
      heading = about && toward(about);
    }
    const route = browsed.byId.get(v.route_id ?? "");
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
    openPage("Plan");
  };
  const mine = !planOption && planner.from.kind === "bus" ? planner.from.trip_id : undefined;

  // The buses on the map: the trip's routes, the route being browsed, or all of them.
  const { id: routeId, direction } = browsed;
  const shown = useMemo(() => {
    const wanted = (v: Vehicle) => {
      if (planRouteIds.size) return v.route_id !== null && planRouteIds.has(v.route_id);
      if (!routeId) return true;
      const sameWay = direction === null || v.direction_id === null || v.direction_id === direction;
      return v.route_id === routeId && sameWay;
    };
    return [...vehicles.values()].filter(
      (v) => (showOutOfService || v.trip_id !== null) && wanted(v),
    );
  }, [vehicles, showOutOfService, routeId, planRouteIds, direction]);
  const marks = new Set(shown.map((v) => ghosts.byTrip.get(v.trip_id ?? "")));
  const legend = useMemo(
    // Until the delays arrive, "No estimate" for every bus would be wrong.
    () =>
      colorMode === "lateness" && !snapshot ? [] : legendFor(colorMode, shown, delays, serverNow),
    [colorMode, shown, snapshot, serverNow],
  );

  // For the route and bus pickers: every bus, and how many are in service on each route.
  const allVehicles = useMemo(() => [...vehicles.values()], [vehicles]);
  const activeByRoute = useMemo(() => {
    const m = new Map<string, number>();
    for (const v of vehicles.values()) {
      if (v.trip_id !== null && v.route_id) m.set(v.route_id, (m.get(v.route_id) ?? 0) + 1);
    }
    return m;
  }, [vehicles]);

  const routeColor = `#${browsed.route?.color ?? "334155"}`;
  const busy = !!(planOption || planner.to || routeId || followed.on);
  const guideHidden = !!planner.picking || (mobile && panelOpen);

  return (
    <GhostContext.Provider value={ghosts}>
      <main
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
          {browsed.shapes && browsed.route && (
            <RouteShapes
              shapes={browsed.shapes}
              color={routeColor}
              direction={direction}
              arrows={browsed.oneWay?.line}
            />
          )}
          {browsed.route && (
            <StopLayer routeId={routeId} color={routeColor} direction={direction} />
          )}
          {incidents && !planner.picking && <IncidentLayer now={serverNow} />}
          <Pane name="follow-route" style={{ zIndex: 390, pointerEvents: "none" }} />
          <BusLayer
            vehicles={shown}
            routes={browsed.byId}
            serverNow={serverNow}
            clockOffsetMs={clockOffsetMs}
            onSelectRoute={(id) => {
              selectRoute(id);
              openPage("Reports");
            }}
            taking={mine ? new Set([mine]) : planTripIds}
            mine={mine}
            oneRoute={!!routeId}
            numbered={planRouteIds.size > 0 || !!routeId || !!mine}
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
              followPath={followed.path}
              step={guideStep}
              bus={guide.awaited}
              here={guide.here}
            />
          )}
          <BusFocus at={busAt} />
          <Follow vehicle={followed.bus} />
          <NearMe
            routes={browsed.byId}
            state={location}
            setState={setLocation}
            request={locateRequest}
            pace={planner.preferences.pace}
          />
          <MapTap onClosePopup={closePopups} onEmptyTap={tapMap} />
        </MapContainer>

        {busy && !planner.picking && (
          <MapActions
            trip={!!planner.to}
            onExit={guide.guiding ? undefined : reset}
            followed={followed}
          />
        )}
        {(share.link || share.stopping) && !guideStep && (
          <div className="sharing-spot">
            <SharingButton share={share} onClick={() => openShare(true)} />
          </div>
        )}
        {sharing && (
          <ShareRide
            share={share}
            trip={toShare}
            to={plan && planner.to ? { ...plan.to, name: placeName } : null}
            onClose={() => openShare(false)}
          />
        )}
        {planOption && guideStep && guide.arrived && (
          <TripFinished
            hidden={guideHidden}
            place={placeName}
            shared={sharedNow}
            onDone={reset}
            onBack={guide.notThereYet}
          />
        )}
        {planOption && guideStep && guide.index !== null && !guide.arrived && (
          <Guide
            hidden={guideHidden}
            pace={planner.preferences.pace}
            steps={guide.steps}
            index={guide.index}
            now={serverNow}
            bus={guide.awaited}
            arrive={timing(planOption).arrive}
            stopsLeft={
              guideStep.kind === "ride" && guideStep.ride.on_board
                ? (stopsLeft ?? undefined)
                : undefined
            }
            onStep={guide.goTo}
            onEnd={() => {
              leaveGuide();
              guide.end();
            }}
            onArrive={guide.arrive}
            share={share}
            onShare={toShare || share.link ? () => openShare(true) : undefined}
          />
        )}
        {planOption && !guideStep && !followed.on && !guideHidden && (
          <button type="button" className="guide-start" onClick={startGuide}>
            {tr("Start trip guide", "Empezar guía")}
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
              pace={planner.preferences.pace}
              routeId={routeId}
              location={location}
              locate={() => locate((n) => n + 1)}
            />
          }
          saved={
            <SavedPage
              routes={routes}
              onSelectRoute={(id) => {
                selectRoute(id);
                setPage("Map");
                setPanelOpen(false);
              }}
            />
          }
          nearbyStart={nearbyStart}
          onNearbyStart={(on) => {
            setNearbyStart(on);
            save("nearbyStart", on);
          }}
          routes={routes}
          activeByRoute={activeByRoute}
          selectedRouteId={routeId}
          onSelectRoute={selectRoute}
          mapKey={{
            showOutOfService,
            onShowOutOfService: setShowOutOfService,
            incidents,
            onIncidents: (enabled) => {
              showIncidents(enabled);
              save("incidents", enabled);
            },
            colorMode,
            onColorMode: setColorMode,
            legend,
          }}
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
                routes: browsed.byId,
                serverNow,
                onChoose: (v, info) => board(v, info && toward(info)),
              }}
              onGuide={startGuide}
              onFollow={() => {
                followed.follow(true);
                setPanelOpen(false);
              }}
              onShowOnMap={() => {
                showMap();
                setFitSignal((n) => n + 1);
              }}
            />
          }
          ways={
            browsed.route && browsed.directions.length > 1 ? (
              <RouteWays
                directions={browsed.directions}
                chosen={direction}
                onChoose={browsed.setDirection}
              />
            ) : undefined
          }
          summary={
            !planOption ? undefined : firstRide && stopsLeft !== null && !guideStep ? (
              <GetOffBar ride={firstRide} left={stopsLeft} />
            ) : (
              <TripBar option={planOption} rides={guide.rides} />
            )
          }
        />
        {planner.picking && <PickBanner picking={planner.picking} onCancel={stopPicking} />}
        <FallbackBanner
          mode={service.mode}
          unreachable={service.unreachable}
          routeSelected={!!browsed.route}
        />
        <StatusBar
          service={service}
          connection={connection}
          clockOffsetMs={clockOffsetMs}
          fetchedAt={fetchedAt}
          shown={shown.length}
          legend={legend}
          problems={marks.has("stopped") || marks.has("unconfirmed")}
          veryLate={marks.has("late")}
        />
      </main>
    </GhostContext.Provider>
  );
}
