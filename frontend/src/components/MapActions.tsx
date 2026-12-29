import { tr } from "../language";
import type { FollowedBus } from "../useFollowBus";

/** Over the map: leave the trip or route on it, and stop following a bus. */
export function MapActions({
  trip,
  onExit,
  followed,
}: {
  /** A trip is on the map, not just a route. */
  trip: boolean;
  /** Missing when something else on screen has the way out. */
  onExit?: () => void;
  followed: FollowedBus;
}) {
  const { on, bus, ended, path } = followed;
  return (
    <div className="map-actions">
      {onExit && (
        <button className="map-exit" onClick={onExit}>
          ✕ {trip ? tr("Exit trip", "Salir del viaje") : tr("Exit route", "Salir de la ruta")}
        </button>
      )}
      {on && (
        <button className="follow" onClick={() => followed.follow(false)}>
          {bus
            ? tr("Following your bus", "Siguiendo tu autobús")
            : ended
              ? tr("Trip ended", "Viaje terminado")
              : tr("Waiting for GPS", "Esperando señal GPS")}{" "}
          {path?.approximate &&
            (path.points.length >= 2
              ? tr("· Approximate path ", "· Recorrido aproximado ")
              : tr("· Full route unavailable ", "· Recorrido no disponible "))}
          {tr("· Stop", "· Detener")}
        </button>
      )}
    </div>
  );
}
