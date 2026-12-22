import type { GhostReason, Vehicle, VehicleDelays } from "./api";

export interface RouteGhosts {
  ghosts: number;
  /** How many of them are only very late, so still coming. */
  late: number;
  /** Vehicles in service on the route now, ghosts included. */
  running: number;
}

export interface Ghosts {
  byTrip: Map<string, GhostReason>;
  byRoute: Map<string, RouteGhosts>;
  /** Trips whose bus has stopped mid-route, too recently to call it a ghost. */
  notMoving: Set<string>;
}

// Warnings older than this say nothing about now.
const MAX_AGE_MS = 3 * 60_000;

/** The ghost buses on the road right now, by trip and by route, whatever the route's record. */
export function ghostsNow(
  vehicles: Iterable<Vehicle>,
  snapshot: Pick<VehicleDelays, "server_time" | "issues" | "not_moving"> | null,
  serverNow: number,
): Ghosts {
  const byTrip: Ghosts["byTrip"] = new Map();
  const byRoute: Ghosts["byRoute"] = new Map();
  const notMoving: Ghosts["notMoving"] = new Set();
  if (!snapshot || serverNow - Date.parse(snapshot.server_time) > MAX_AGE_MS)
    return { byTrip, byRoute, notMoving };
  const running = new Map<string, number>();
  for (const v of vehicles) {
    if (!v.trip_id || !v.route_id) continue;
    running.set(v.route_id, (running.get(v.route_id) ?? 0) + 1);
    if (snapshot.not_moving?.[v.vehicle_id] === v.trip_id) notMoving.add(v.trip_id);
    const issue = snapshot.issues?.[v.vehicle_id];
    // A warning belongs to one trip: the same bus can start its next one normally.
    if (issue?.trip_id !== v.trip_id) continue;
    byTrip.set(v.trip_id, issue.reason);
    const route = byRoute.get(v.route_id) ?? { ghosts: 0, late: 0, running: 0 };
    route.ghosts++;
    if (issue.reason === "late") route.late++;
    byRoute.set(v.route_id, route);
  }
  for (const [id, route] of byRoute) route.running = running.get(id) ?? route.ghosts;
  return { byTrip, byRoute, notMoving };
}
