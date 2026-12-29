import type { Route } from "../api";
import { tr } from "../language";
import { useFavorites } from "../storage";
import { SavedPlaces } from "./HomeAndWork";
import { RouteBadge } from "./RouteBadge";
import { SavedStops } from "./Stops";

/** Everything the rider has saved on this device. */
export function SavedPage({
  routes,
  onSelectRoute,
}: {
  routes: Route[];
  onSelectRoute: (routeId: string) => void;
}) {
  const [favorites] = useFavorites();
  return (
    <section>
      <SavedPlaces />
      <SavedStops />
      <h2>{tr("Favorite routes", "Rutas favoritas")}</h2>
      {!favorites.length && (
        <p>{tr("Choose a route, then tap its star.", "Elige una ruta y toca su estrella.")}</p>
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
