import { markerName, type Route } from "../api";

/** The route number, edged in its route's color. */
export function RouteBadge({ route }: { route: Pick<Route, "route_id" | "short_name" | "color"> }) {
  return (
    <span className="route-badge" style={{ borderColor: `#${route.color ?? "334155"}` }}>
      {markerName(route)}
    </span>
  );
}
