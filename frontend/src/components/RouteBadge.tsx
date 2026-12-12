import { routeLabel, type Route } from "../api";

type BadgeRoute = Pick<Route, "route_id" | "short_name" | "color" | "text_color">;

/** Black or white, whichever reads better on the background (for routes with no text color). */
function readableText(hex: string): string {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lum = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const l = 0.2126 * lum(r) + 0.7152 * lum(g) + 0.0722 * lum(b);
  return l > 0.4 ? "000000" : "ffffff";
}

/** The route number in the agency's own colors. */
export function RouteBadge({ route }: { route: BadgeRoute }) {
  const background = route.color ?? "334155";
  const text =
    route.text_color && route.text_color.toLowerCase() !== background.toLowerCase()
      ? route.text_color
      : readableText(background);
  return (
    <span className="route-badge" style={{ background: `#${background}`, color: `#${text}` }}>
      {routeLabel(route)}
    </span>
  );
}
