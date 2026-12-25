import { useEffect, useMemo, useRef, useState } from "react";

import { fetchBuses, type BusInfo, type LatLon, type Route, type Vehicle } from "../api";
import { routeLabel, routeName, tidyName, toward } from "../format";
import { tr } from "../language";
import { miles } from "../placeSearch";
import { locate } from "../usePlanner";
import { isTrain } from "./ModeIcon";
import { RouteBadge } from "./RouteBadge";

/** What choosing a bus needs from the live map. */
export interface LiveBuses {
  vehicles: Vehicle[];
  routes: Map<string, Route>;
  serverNow: number;
  onChoose: (vehicle: Vehicle, info?: BusInfo) => void;
}

// A position can be half a minute old, which is a few blocks for a moving bus.
const NEAR_MILES = 0.75;
const NEAR_MAX_AGE_MS = 3 * 60_000;
const ROUTE_MAX_AGE_MS = 10 * 60_000;
const NEAR_LIMIT = 6;
const MAX_LISTED = 60;

/** "8" finds route 8 before 88, and both before a street name with an 8 in it. */
function matchRoutes(routes: Route[], query: string): Route[] {
  const q = query.trim().toLowerCase();
  const place = (r: Route) => {
    const label = routeLabel(r).toLowerCase();
    const name = `${routeName(r)} ${r.long_name ?? ""}`.toLowerCase();
    return label === q ? 0 : label.startsWith(q) ? 1 : name.includes(q) ? 2 : 3;
  };
  return routes
    .filter((r) => place(r) < 3)
    .sort(
      (a, b) =>
        (q ? place(a) - place(b) : 0) ||
        routeName(a).localeCompare(routeName(b), undefined, { numeric: true }),
    );
}

const howFar = (away: number) =>
  away < 0.1
    ? tr("right by you", "junto a ti")
    : `${away.toFixed(1)} ${tr("miles away", "millas")}`;

/** For riders already on a bus or train: find it by location, by route, or on the map. */
export function BusPicker({
  live,
  onMap,
  onBack,
}: {
  live: LiveBuses;
  onMap: () => void;
  onBack: () => void;
}) {
  const { vehicles, routes, onChoose } = live;
  // The list stays still while it's read; buses keep moving behind it.
  const [found, setFound] = useState<{ buses: Vehicle[]; near?: LatLon; route?: Route } | null>(
    null,
  );
  const [info, setInfo] = useState<Map<string, BusInfo>>(new Map());
  const [query, setQuery] = useState("");
  const [locating, setLocating] = useState(false);
  const [noLocation, setNoLocation] = useState(false);
  const latest = useRef(live);
  latest.current = live;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const running = useMemo(() => {
    const ids = new Set(vehicles.filter((v) => v.trip_id).map((v) => v.route_id));
    return matchRoutes(
      [...routes.values()].filter((r) => ids.has(r.route_id)),
      query,
    );
  }, [vehicles, routes, query]);

  useEffect(() => {
    const trips = found?.buses.map((v) => v.trip_id!) ?? [];
    if (!trips.length) return;
    const controller = new AbortController();
    fetchBuses(trips, controller.signal)
      .then((rows) => setInfo(new Map(rows.map((r) => [r.trip_id, r]))))
      .catch(() => {}); // The list still works by route and bus number.
    return () => controller.abort();
  }, [found]);

  const recent = (maxAge: number) =>
    latest.current.vehicles.filter(
      (v) => v.trip_id && latest.current.serverNow - Date.parse(v.gps_ts) < maxAge,
    );
  const findNear = async () => {
    setLocating(true);
    setNoLocation(false);
    try {
      const at = await locate(5000);
      if (!mounted.current) return;
      const buses = recent(NEAR_MAX_AGE_MS)
        .map((v) => ({ v, away: miles(at, v) }))
        .filter((b) => b.away <= NEAR_MILES)
        .sort((a, b) => a.away - b.away)
        .slice(0, NEAR_LIMIT)
        .map((b) => b.v);
      setFound({ buses, near: at });
    } catch {
      if (mounted.current) setNoLocation(true);
    } finally {
      if (mounted.current) setLocating(false);
    }
  };
  const showRoute = (route: Route) =>
    setFound({
      route,
      buses: recent(ROUTE_MAX_AGE_MS)
        .filter((v) => v.route_id === route.route_id)
        .slice(0, MAX_LISTED),
    });

  const heading = (v: Vehicle) => {
    const i = info.get(v.trip_id!);
    return i ? toward(i) : "";
  };
  const buses = found?.route
    ? [...found.buses].sort(
        (a, b) => heading(a).localeCompare(heading(b)) || a.vehicle_id.localeCompare(b.vehicle_id),
      )
    : (found?.buses ?? []);

  return (
    <section
      className="bus-picker"
      aria-label={tr("Which bus are you on?", "¿En qué autobús vas?")}
    >
      <h4>{tr("Which bus or train are you on?", "¿En qué autobús o tren vas?")}</h4>
      <button
        type="button"
        className="big-button"
        onClick={() => (found ? setFound(null) : onBack())}
      >
        ‹ {tr("Back", "Volver")}
      </button>
      {!found && (
        <>
          <button
            type="button"
            className="big-button big-button--main"
            disabled={locating}
            onClick={() => void findNear()}
          >
            {locating
              ? tr("Finding you…", "Buscando tu ubicación…")
              : tr("Find the bus I'm on", "Buscar el autobús en el que voy")}
          </button>
          {noLocation && (
            <p role="alert">
              {tr(
                "We couldn't get your location. Choose your route below, or tap your bus on the map.",
                "No pudimos obtener tu ubicación. Elige tu ruta abajo o toca tu autobús en el mapa.",
              )}
            </p>
          )}
          <button type="button" className="big-button" onClick={onMap}>
            {tr("Tap it on the map", "Tocarlo en el mapa")}
          </button>
          <label>
            <strong>{tr("Or choose your route", "O elige tu ruta")}</strong>
            <input
              className="place__input"
              type="search"
              autoComplete="off"
              placeholder={tr("Route number or name", "Número o nombre de la ruta")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <ul className="place__list">
            {running.map((r) => (
              <li key={r.route_id}>
                <button type="button" className="place__option" onClick={() => showRoute(r)}>
                  <RouteBadge route={r} />
                  <span className="place__text">
                    {r.long_name ? tidyName(r.long_name) : routeName(r)}
                  </span>
                </button>
              </li>
            ))}
            {!running.length && (
              <li className="place__note">
                {vehicles.length
                  ? tr("No buses are running on that route now.", "No hay autobuses en esa ruta.")
                  : tr("Live buses aren't available right now.", "No hay datos en vivo ahora.")}
              </li>
            )}
          </ul>
        </>
      )}
      {found && (
        <>
          <p role="status">
            {buses.length
              ? found.near
                ? tr("Closest to you first. Tap yours.", "Los más cercanos primero. Toca el tuyo.")
                : tr("Tap the one you're on.", "Toca en el que vas.")
              : found.near
                ? tr(
                    "No buses are close to you right now. Go back to choose your route.",
                    "No hay autobuses cerca de ti ahora. Vuelve para elegir tu ruta.",
                  )
                : tr("No buses are running on that route now.", "No hay autobuses en esa ruta.")}
          </p>
          <ul className="place__list">
            {buses.map((v) => {
              const route = routes.get(v.route_id ?? "");
              const about = info.get(v.trip_id!);
              return (
                <li key={v.vehicle_id}>
                  <button
                    type="button"
                    className="place__option"
                    onClick={() => onChoose(v, about)}
                  >
                    {route && <RouteBadge route={route} />}
                    <span className="place__text">
                      <strong>
                        {about && toward(about)
                          ? tr("toward ", "hacia ") + toward(about)
                          : route?.long_name && tidyName(route.long_name)}
                      </strong>
                      {about?.next_stop && (
                        <span>
                          {tr("Next stop:", "Próxima parada:")} {tidyName(about.next_stop)}
                        </span>
                      )}
                      <small>
                        {isTrain(route?.route_type)
                          ? tr("Train number", "Tren número")
                          : tr("Bus number", "Autobús número")}{" "}
                        {v.vehicle_id}
                        {found.near && ` · ${howFar(miles(found.near, v))}`}
                      </small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
