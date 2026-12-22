import type { LatLon, Place } from "./api";

export type Entry = [string, string, string, number, number, string];
export const clean = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const synonyms: Record<string, string> = {
  pizzeria: "pizza",
  supermercado: "supermarket",
  farmacia: "pharmacy",
  restaurante: "restaurant",
  escuela: "school",
  biblioteca: "library",
  parque: "park",
  gasolinera: "fuel",
  cafeteria: "cafe",
  aeropuerto: "airport",
};
export function indexPlaces(rows: Entry[]) {
  return rows.map(([name, street, city, lat, lon, tags]) => ({
    name,
    street,
    city,
    lat,
    lon,
    normalized: clean(name),
    terms: clean([name, street, city, tags].join(" ")),
  }));
}
type Index = ReturnType<typeof indexPlaces>;
let cache: Promise<Index> | undefined;
export function catalog() {
  return (cache ??= fetch("/places.json")
    .then((r) => r.json())
    .then((data) => indexPlaces(data.places))
    .catch(() => {
      cache = undefined;
      return [];
    }));
}
export function matches(index: Index, query: string, near: string) {
  const q = clean(query);
  if (q.length < 3) return [];
  const words = q.split(" ");
  const exact = index.filter((r) => r.normalized === q);
  const stores = exact.filter((r) => r.terms.includes("supermarket"));
  const pool = stores.length >= 3 ? stores : index;
  return pool
    .filter((r) =>
      words.every((w) => r.terms.includes(w) || (synonyms[w] && r.terms.includes(synonyms[w]))),
    )
    .sort((a, b) => Number(b.normalized.startsWith(q)) - Number(a.normalized.startsWith(q)))
    .map(({ name, street, city, lat, lon }) => ({
      name,
      lat,
      lon,
      address: [street, city.startsWith("~") ? near + city.slice(1) : city]
        .filter(Boolean)
        .join(", "),
    }));
}
export function miles(a: LatLon, b: LatLon) {
  return Math.hypot(
    (a.lat - b.lat) * 69.09,
    (a.lon - b.lon) * 69.09 * Math.cos(((a.lat + b.lat) * Math.PI) / 360),
  );
}
export function combine(local: Place[], remote: Place[], origin?: LatLon) {
  const results = [...local];
  for (const p of remote)
    if (!results.some((x) => clean(x.name) === clean(p.name) && miles(x, p) < 0.05))
      results.push(p);
  if (origin) results.sort((a, b) => miles(origin, a) - miles(origin, b));
  return results;
}
