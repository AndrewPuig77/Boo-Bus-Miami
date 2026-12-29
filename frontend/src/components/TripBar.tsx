import type { PlanBus, PlanOption, RideLeg, Vehicle } from "../api";
import { clockTime, stopName } from "../format";
import { vehicleOn } from "../guide";
import { stopsLeft } from "../journey";
import { tr } from "../language";
import { timing } from "../ranking";
import { atTime, RideIcon } from "./TripChoice";

/** For a rider on the bus already: how many stops until it's time to get off. */
export function stopsToGo(
  ride: RideLeg | undefined,
  bus: PlanBus | undefined,
  vehicles: Map<string, Vehicle>,
): number | null {
  if (!ride?.on_board || !bus) return null;
  const now = vehicleOn(vehicles.values(), ride.trip_id);
  return stopsLeft(bus.stops, ride.alight, now?.stop_id);
}

/** The trip on the map, in the minimized panel's bar. */
export function TripBar({ option, rides }: { option: PlanOption; rides: RideLeg[] }) {
  return (
    <span className="panel__trip">
      {rides.map((r) => (
        <RideIcon key={r.trip_id} leg={r} short />
      ))}
      <span className="panel__arrive">
        <small>{tr("Arrive", "Llegada")}</small> {clockTime(timing(option).arrive)}
      </span>
    </span>
  );
}

/** In its place while on the bus: when to get off. */
export function GetOffBar({ ride, left }: { ride: RideLeg; left: number }) {
  return (
    <span className="countdown">
      <strong>
        {left === 1
          ? tr("Get off at the next stop", "Baja en la próxima parada")
          : tr(`Get off in ${left} stops`, `Baja en ${left} paradas`)}
      </strong>
      <span>
        {stopName(ride.alight)} · {atTime(ride.alight.at, ride)}
      </span>
    </span>
  );
}
