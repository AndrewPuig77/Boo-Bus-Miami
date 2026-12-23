import { stationName } from "./stationName";
import { distinctColors } from "./rideColors";
import type { Preferences } from "./ranking";
import { tr } from "./language";
import { cityName } from "./routeNames";
// Shapes of the backend's responses (backend/app/api) and small fetch helpers.

export interface Vehicle {
  vehicle_id: string;
  gps_ts: string; // ISO time of the bus's own GPS fix
  lat: number;
  lon: number;
  bearing: number | null;
  speed: number | null; // metres per second
  trip_id: string | null; // null when the bus is not running a scheduled trip
  route_id: string | null;
  direction_id: number | null;
  stop_id: string | null;
  /** The place in the trip of the stop it's at or heading to. */
  current_stop_sequence?: number | null;
}

export interface VehicleMessage {
  type: "snapshot" | "update";
  server_time: string;
  vehicles: Vehicle[];
}

export interface Route {
  route_id: string;
  short_name: string | null;
  long_name: string | null;
  route_type: number | null;
  color: string | null; // hex without '#'
  text_color: string | null;
}

export interface FeedStatus {
  last_attempt: string | null;
  last_ok: string | null;
  last_error: string | null;
}

/** live: fresh data. delayed: a few polls missed. down: fallback mode (schedule and history). */
export type LiveMode = "live" | "delayed" | "down";

export interface StatusResponse {
  server_time: string;
  mode: LiveMode;
  feeds: Record<string, FeedStatus>;
}

export interface ShapeCollection {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    geometry: { type: "LineString"; coordinates: [number, number][] };
    properties: {
      shape_id: string;
      direction_id: number | null;
      headsign: string | null;
      trips: number;
    };
  }[];
}

export type TripStatus = "completed" | "partial" | "canceled" | "ghost" | "no_data";

export interface RouteRanking {
  route_id: string;
  short_name: string | null;
  long_name: string | null;
  color: string | null;
  text_color: string | null;
  trips: number;
  ghost: number;
  canceled: number;
  missed_pct: number;
}

export interface TodaySummary {
  service_date: string | null; // null until the detection job has judged any trips
  updated_at?: string | null;
  trips?: Record<TripStatus, number>;
  on_time_pct?: number | null;
  bunching_events?: number;
  worst_routes?: RouteRanking[];
}

type RouteInfo = Pick<Route, "route_id" | "short_name" | "long_name" | "color" | "text_color">;

export type Grade = "A" | "B" | "C" | "D" | "F";

export interface ReportCard extends RouteInfo {
  days: number;
  judged: number;
  trips: Record<TripStatus, number>;
  showed_up_pct: number | null;
  ghost_pct: number | null;
  canceled_pct: number | null;
  on_time_pct: number | null;
  typical_delay_s: number | null;
  bunching_per_100_trips: number | null;
  grade: Grade | null; // null until a route has enough judged trips
  score: number | null;
}

export interface ReportCards {
  days: number;
  since: string;
  routes: ReportCard[];
}

export interface Breakdown {
  judged: number;
  missed_pct: number | null;
  on_time_pct: number | null;
}

export interface RouteReport extends Partial<ReportCard> {
  route_id: string;
  since: string;
  period_days: number;
  judged: number;
  grade: Grade | null;
  daily: (Breakdown & { date: string })[];
  by_hour: (Breakdown & { hour: number })[];
}

export interface Stop {
  stop_id: string;
  name: string | null;
  code: string | null;
  lat: number;
  lon: number;
  directions: number[];
}

export interface Departure {
  trip_id: string;
  route: RouteInfo;
  direction_id: number | null;
  headsign: string | null;
  scheduled_at: string;
  live: {
    status: "canceled" | "tracking" | "not_tracking" | "unknown"; // unknown: live data down
    vehicle_id: string | null;
    gps_ts: string | null;
  };
  history: {
    samples: number;
    early: string | null; // 10th percentile arrival
    typical: string | null;
    late: string | null; // 90th percentile arrival
    trips_judged: number;
    missed_pct: number | null;
  };
}

export interface Departures {
  stop: Pick<Stop, "stop_id" | "name" | "code">;
  server_time: string;
  mode?: LiveMode;
  departures: Departure[];
}

/** A running trip, for the bus popup: progress against the schedule and its track record. */
export interface TripDetail {
  trip_id: string;
  service_date: string;
  headsign: string | null;
  direction_id: number | null;
  route: RouteInfo & {
    grade: Grade | null;
    on_time_pct: number | null;
    showed_up_pct: number | null;
  };
  stop_path?: [number, number][] | null; // Full stop sequence when no street geometry exists
  shape: { type: "LineString"; coordinates: [number, number][] } | null;
  progress: { stops_total: number; stops_passed: number };
  // The last stop the bus has passed, and how late it was there.
  latest: { stop_id: string; stop_name: string | null; delay_s: number; at: string } | null;
  next_stop: { stop_id: string; stop_name: string | null; scheduled_at: string } | null;
  history: { days: number; judged: number; showed_up: number; typical_delay_s: number | null };
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  // A stalled connection should eventually show saved trips and departures.
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort);
  const timeout = setTimeout(() => controller.abort(new Error("Request timed out")), 15000);
  try {
    const response = await fetch(path, { signal: controller.signal });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return (await response.json()) as T;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

export const fetchRoutes = (signal?: AbortSignal) => getJson<Route[]>("/api/routes", signal);
export const fetchStatus = (signal?: AbortSignal) => getJson<StatusResponse>("/api/status", signal);
export const fetchShapes = (routeId: string, signal?: AbortSignal) =>
  getJson<ShapeCollection>(`/api/routes/${encodeURIComponent(routeId)}/shapes`, signal);

export const fetchToday = (signal?: AbortSignal) => getJson<TodaySummary>("/api/today", signal);
export const fetchReportCards = (signal?: AbortSignal) =>
  getJson<ReportCards>("/api/report-cards", signal);
export const fetchRouteReport = (routeId: string, signal?: AbortSignal) =>
  getJson<RouteReport>(`/api/routes/${encodeURIComponent(routeId)}/report`, signal);
export const fetchTrip = (tripId: string, signal?: AbortSignal) =>
  getJson<TripDetail>(`/api/trips/${encodeURIComponent(tripId)}`, signal);
export interface NearbyStop extends Omit<Stop, "directions"> {
  distance_m: number;
  route_ids: string[];
}
export type GhostReason = "stopped" | "late" | "unconfirmed";
export interface VehicleDelays {
  issues?: Record<string, { trip_id: string; reason: GhostReason }>;
  /** vehicle_id -> trip_id of buses stopped mid-route for 15 minutes. */
  not_moving?: Record<string, string>;
  server_time: string;
  delays: Record<string, number>; // vehicle_id -> seconds late (negative: early)
}
export const fetchNearbyStops = (lat: number, lon: number, signal?: AbortSignal) =>
  getJson<NearbyStop[]>(`/api/stops/nearby?lat=${lat}&lon=${lon}`, signal);
export const fetchDelays = (signal?: AbortSignal) =>
  getJson<VehicleDelays>("/api/vehicles/delays", signal);
export const fetchStops = (routeId: string, signal?: AbortSignal) =>
  getJson<Stop[]>(`/api/routes/${encodeURIComponent(routeId)}/stops`, signal);
export const fetchDepartures = (stopId: string, routeId?: string, signal?: AbortSignal) =>
  getJson<Departures>(
    `/api/stops/${encodeURIComponent(stopId)}/departures` +
      (routeId ? `?route_id=${encodeURIComponent(routeId)}` : ""),
    signal,
  );

// Trip planner (backend/app/api/plan.py)

/** A place found by name, from OpenStreetMap. */
export interface Place {
  name: string;
  address: string;
  lat: number;
  lon: number;
}

export interface PlanStop {
  wheelchair?: boolean | null;
  stop_id: string;
  name: string | null;
  code: string | null;
  lat: number;
  lon: number;
}

export interface WalkLeg {
  type: "walk";
  to: PlanStop | null; // null: the destination itself
  duration_s: number;
  distance_m?: number;
  transfer?: boolean; // the walk between two buses
}

export interface RideLeg {
  forecast?: {
    adjustment_s: number;
    segments: number;
    traffic_s: number;
    incident: "crash" | "blockage" | "congestion" | null;
  };
  next_departure_gap_s?: number | null;
  wheelchair?: boolean | null;
  type: "bus";
  /** The rider is already on this one; `board` is the last stop it reached. */
  on_board?: boolean;
  trip_id: string;
  route: RouteInfo;
  route_type: number | null; // GTFS: 3 bus, 2 Metrorail, 0 Metromover
  direction_id: number | null;
  headsign: string | null;
  last_stop: string | null;
  // sequence: the stop's place in the trip.
  board: PlanStop & { at: string; sequence?: number; delays_s?: number[] };
  alight: PlanStop & { at: string; sequence?: number; delays_s?: number[] };
  stops: number;
  path: [number, number][]; // [lat, lon] of each stop on the ride
  record: {
    grade: Grade | null;
    judged: number;
    showed_up_pct: number | null;
    on_time_pct?: number | null;
    ghost_pct: number | null;
    typical_delay_s: number | null;
  } | null;
  live: {
    possible_no_show?: boolean;
    ghost_reason?: GhostReason;
    not_moving?: boolean;
    // scheduled: not due yet. not_tracking: due soon, but no bus is on the road for it.
    // untracked: a route that never reports positions. unknown: live data is down.
    status: "tracking" | "not_tracking" | "scheduled" | "untracked" | "unknown";
    vehicle_id: string | null;
    delay_s: number | null;
    route_running_late_s: number | null;
    gps_age_s?: number | null;
  };
}

export type PlanLeg = WalkLeg | RideLeg;

export interface PlanOption {
  transfers: number;
  leave_at: string;
  arrive_at: string;
  walk_s: number;
  legs: PlanLeg[];
}

export type PlanNote =
  "walk" | "no_stops_near_start" | "no_stops_near_end" | "no_buses" | "no_schedule" | "bus_gone";

/** The bus the rider is on: where it is, and when it should reach the stops it has left. */
export interface PlanBus extends LatLon {
  trip_id: string;
  vehicle_id: string;
  gps_age_s: number;
  route: RouteInfo;
  route_type: number | null;
  headsign: string | null;
  last_stop: string | null;
  /** The stop the rider chose, by its place in the trip; null when the best one is found. */
  get_off: number | null;
  stops: {
    sequence: number;
    stop_id: string;
    name: string | null;
    lat: number;
    lon: number;
    at: string;
  }[];
}

export interface Plan {
  bus?: PlanBus;
  possibleNoShows?: RideLeg[];
  server_time: string;
  distance_m: number;
  walk_only_s: number;
  mode: LiveMode | null;
  options: PlanOption[];
  note: PlanNote | null;
  /** Set by rank(): the trip to show first, and a quicker but less reliable one worth offering. */
  best?: string;
  faster?: string;
}

export interface LatLon {
  lat: number;
  lon: number;
}

/** Where a trip starts: a point, or the bus the rider is on. */
export interface Start extends LatLon {
  trip_id?: string;
  get_off?: number;
}

/** Enough about a running bus to recognize it. */
export interface BusInfo {
  trip_id: string;
  headsign: string | null;
  route_type: number | null;
  last_stop: string | null;
  next_stop: string | null;
}
export const fetchBuses = (trips: string[], signal?: AbortSignal) =>
  getJson<BusInfo[]>(`/api/buses?trips=${encodeURIComponent(trips.join(","))}`, signal);

export const fetchPlaces = (query: string, signal?: AbortSignal) =>
  getJson<Place[]>(`/api/places?q=${encodeURIComponent(query)}`, signal);
/** The streets or tracks between two stops of a trip, as [lat, lon]. */
export const fetchRidePath = (tripId: string, from: number, to: number) =>
  getJson<[number, number][]>(
    `/api/trips/${encodeURIComponent(tripId)}/path?from=${from}&to=${to}`,
  );
/** The way on foot between two points: its real length and its path, as [lat, lon]. */
export interface Walk {
  distance_m: number;
  path: [number, number][];
}
export const fetchWalk = (from: LatLon, to: LatLon) =>
  getJson<Walk>(
    `/api/walk?from_lat=${from.lat}&from_lon=${from.lon}&to_lat=${to.lat}&to_lon=${to.lon}`,
  );
export const fetchPlan = (from: Start, to: LatLon, prefs: Preferences, signal?: AbortSignal) =>
  getJson<Plan>(
    `/api/plan?${
      from.trip_id
        ? `on_trip=${encodeURIComponent(from.trip_id)}${from.get_off ? `&get_off=${from.get_off}` : ""}`
        : `from_lat=${from.lat}&from_lon=${from.lon}`
    }&to_lat=${to.lat}&to_lon=${to.lon}&max_walk_s=${prefs.walk * 60}&transit=${prefs.transit}&accessible=${prefs.accessible}${prefs.far ? "&far=true" : ""}&walk_speed=${prefs.pace}${prefs.roomy ? "&roomy_transfers=true" : ""}`,
    signal,
  ).then((plan) => ({ ...plan, options: plan.options.map(distinctColors) }));

/** Clock time in Miami, whatever the viewer's time zone: "7:45 PM". */
export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(tr("en-US", "es-US"), {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/New_York",
  });
}

export function routeLabel(route: Pick<Route, "route_id" | "short_name">): string {
  return route.short_name ?? route.route_id;
}

const RAIL_NAMES: Record<string, string> = {
  // Metrorail is one route in the county's schedule; "toward" tells the lines apart.
  "2600": "Metrorail",
  MMI: tr("Metromover Inner Loop", "Metromover circuito interior"),
  MMO: tr("Metromover Outer Loop", "Metromover circuito exterior"),
  MIA: tr("Airport train", "Tren del aeropuerto"),
};

// Short enough to sit on a moving marker.
const RAIL_SHORT: Record<string, string> = {
  "2600": "Metrorail",
  MMI: tr("Mover Inner", "Mover int."),
  MMO: tr("Mover Outer", "Mover ext."),
  MIA: tr("Airport", "Aeropuerto"),
};
export function markerName(route: Pick<Route, "route_id" | "short_name">): string {
  const label = routeLabel(route);
  return RAIL_SHORT[label.toUpperCase()] ?? cityName(label) ?? label;
}

/** The name a rider would say out loud, where there is room for it. */
export function routeName(route: Pick<Route, "route_id" | "short_name">): string {
  const label = routeLabel(route);
  return RAIL_NAMES[label.toUpperCase()] ?? cityName(label) ?? label;
}

/** "bus 9", "Coral Gables bus" or "Metrorail", for use in a sentence. */
export function rideName(
  route: Pick<Route, "route_id" | "short_name">,
  routeType: number | null,
): string {
  const name = routeName(route);
  if (routeType !== 3) return name;
  return cityName(routeLabel(route))
    ? tr(`${name} bus`, `autobús ${name}`)
    : tr("bus ", "autobús ") + name;
}
export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// Kept upper case when tidying names: directions and well-known abbreviations.
const KEEP_UPPER = new Set([
  "N",
  "S",
  "E",
  "W",
  "NE",
  "NW",
  "SE",
  "SW",
  "US",
  "SR",
  "FIU",
  "MDC",
  "VA",
  "II",
]);
const KEEP_LOWER = new Set(["via", "to", "and", "of"]);

/** The agency's ALL-CAPS names in title case: "AVENTURA-DOWNTOWN VIA NE 2 AVE" → "Aventura-Downtown via NE 2 Ave". */
export function tidyName(name: string): string {
  name = stationName(name);
  // Names already in mixed case ("City of Coral Gables Trolley") are left alone.
  if (name !== name.toUpperCase()) return name;
  return name.replace(/[A-Z][A-Z']*/g, (word, offset: number) => {
    if (KEEP_UPPER.has(word)) return word;
    const lower = word.toLowerCase();
    if (offset > 0 && KEEP_LOWER.has(lower)) return lower;
    // Letters straight after a number are a suffix: "7ST" → "7st".
    if (offset > 0 && /\d/.test(name[offset - 1])) return lower;
    return lower[0].toUpperCase() + lower.slice(1);
  });
}

/** Headsigns repeat the route number ("100 - DOWNTOWN MIAMI"); badges already show it. */
export function destination(headsign: string): string {
  return tidyName(headsign.replace(/^[A-Za-z]*\d+[A-Za-z]*\s*-\s*/, ""));
}

/** "17 min late", "2 min early", "on time"; whole minutes. */
export function delayText(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes === 0) return tr("on time", "a tiempo");
  return minutes > 0
    ? minutes + tr(" min late", " min de retraso")
    : -minutes + tr(" min early", " min de adelanto");
}

/** Whether a delay counts as on time: 1 minute early to 5 minutes late, as in the report cards. */
export function isOnTime(seconds: number): boolean {
  return seconds >= -60 && seconds <= 300;
}

export interface Incident {
  lat: number;
  lon: number;
  reported_at: string;
  kind: "crash" | "blockage" | "congestion";
  road: string;
  detail: string;
  blocked: boolean;
}

export const fetchIncidents = (signal: AbortSignal) =>
  getJson<Incident[]>("/api/incidents", signal);

/** Which way a ride goes. Rail headsigns are service notes, so trains use their last stop. */
export function toward(ride: Pick<RideLeg, "route_type" | "last_stop" | "headsign">): string {
  if (ride.route_type !== 3 && ride.last_stop) {
    return tidyName(ride.last_stop);
  }
  return ride.headsign
    ? destination(ride.headsign)
    : ride.last_stop
      ? tidyName(ride.last_stop)
      : "";
}
