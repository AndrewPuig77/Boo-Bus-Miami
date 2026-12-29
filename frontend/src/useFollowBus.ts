import { useEffect, useState } from "react";

import type { RideLeg, Vehicle } from "./api";
import { useFollowPath } from "./components/Follow";
import { vehicleOn } from "./guide";
import { arrivalDelay } from "./ranking";
import type { Connection } from "./useLiveVehicles";

const TOO_OLD_MS = 180_000;

/** Keeping the map on the bus of the trip's current ride. */
export function useFollowBus(
  rides: RideLeg[],
  journey: string | null,
  vehicles: Map<string, Vehicle>,
  connection: Connection,
  serverNow: number,
) {
  const [on, follow] = useState(false);
  useEffect(() => follow(false), [journey]);
  const ride = rides.find(
    (r) => r.route_type === 3 && Date.parse(r.alight.at) + 1000 * arrivalDelay(r) > serverNow,
  );
  const path = useFollowPath(on ? ride?.trip_id : undefined);
  const bus =
    on && connection === "live" && ride ? vehicleOn(vehicles.values(), ride.trip_id) : undefined;
  return {
    on,
    follow,
    path,
    /** The bus, while its position is recent enough to follow. */
    bus: bus && serverNow - Date.parse(bus.gps_ts) < TOO_OLD_MS ? bus : undefined,
    ended: !ride,
  };
}
export type FollowedBus = ReturnType<typeof useFollowBus>;
