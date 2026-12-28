// How routes, stops, directions and times are written for riders.

import type { RideLeg, Route } from "./api";
import { tr } from "./language";
import type { RouteDirection } from "./routeDirections";
import { cityName } from "./routeNames";
import { stationName } from "./stationName";

/** Clock time in Miami, whatever the viewer's time zone: "7:45 PM". */
export function clockTime(at: string | number): string {
  return new Date(at).toLocaleTimeString(tr("en-US", "es-US"), {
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

/** For text put into a map marker's HTML. */
export const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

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

/** A stop's name, or its number when it has none. */
export const stopName = (s: { name: string | null; stop_id: string }) =>
  s.name ? tidyName(s.name) : tr("Stop ", "Parada ") + s.stop_id;

/** "17 min late", "2 min early", "on time"; whole minutes. */
export function delayText(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes === 0) return tr("on time", "a tiempo");
  return minutes > 0
    ? minutes + tr(" min late", " min de retraso")
    : -minutes + tr(" min early", " min de adelanto");
}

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

/** "8 min", "1 h 5 min"; never less than a minute. */
export function minutes(seconds: number): string {
  const m = Math.max(1, Math.round(seconds / 60));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim();
}

/** "to Aventura" or "Northbound": one way along a route. */
export function directionName(d: RouteDirection): string {
  if (d.headsign)
    return tr("to\u00a0", "a\u00a0") + destination(d.headsign).replace(/ via .*$/i, "");
  const ways = {
    north: tr("Northbound", "Hacia el norte"),
    south: tr("Southbound", "Hacia el sur"),
    east: tr("Eastbound", "Hacia el este"),
    west: tr("Westbound", "Hacia el oeste"),
  };
  return d.way ? ways[d.way] : tr("Direction ", "Dirección ") + (d.id + 1);
}
