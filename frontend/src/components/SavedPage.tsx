import type { Route } from "../api";
import { tr } from "../language";
import { useFavorites } from "../storage";
import { SavedPlaces } from "./HomeAndWork";
import { RouteBadge } from "./RouteBadge";
import { SavedStops } from "./Stops";

/** Everything the rider has saved on this device. */
export function SavedPage({
  routes,
  nearbyStart,
  onNearbyStart,
  onSelectRoute,
}: {
  routes: Route[];
  /** Open on nearby stops at launch. */
  nearbyStart: boolean;
  onNearbyStart: (on: boolean) => void;
  onSelectRoute: (routeId: string) => void;
}) {
  const [favorites] = useFavorites();
  return (
    <section>
      <label className="check">
        <input
          type="checkbox"
          checked={nearbyStart}
          onChange={(e) => onNearbyStart(e.target.checked)}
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
          <button className="saved-row" key={r.route_id} onClick={() => onSelectRoute(r.route_id)}>
            <RouteBadge route={r} /> {r.long_name}
          </button>
        ))}
    </section>
  );
}
