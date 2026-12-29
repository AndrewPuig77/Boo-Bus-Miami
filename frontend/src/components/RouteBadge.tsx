import type { Route } from "../api";
import { markerName } from "../format";
import { tr } from "../language";

/** The route number, edged in its route's color. */
export function RouteBadge({ route }: { route: Pick<Route, "route_id" | "short_name" | "color"> }) {
  return (
    <span className="route-badge" style={{ borderColor: `#${route.color ?? "334155"}` }}>
      <span className="visually-hidden">{tr("Route", "Ruta")} </span>
      {markerName(route)}
    </span>
  );
}
