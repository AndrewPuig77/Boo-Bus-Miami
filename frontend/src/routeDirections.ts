import type { ShapeCollection } from "./api";

export interface RouteDirection {
  id: number;
  /** Where it goes, or which way ("Northbound") when both directions share a name. */
  headsign: string | null;
  way: "north" | "south" | "east" | "west" | null;
  /** Its usual path, as [lat, lon]. */
  line: [number, number][];
}

/** A route's directions, each with the path most of its trips take. */
export function routeDirections(shapes: ShapeCollection, train: boolean): RouteDirection[] {
  const ids = [...new Set(shapes.features.map((f) => f.properties.direction_id))]
    .filter((id) => id !== null)
    .sort();
  const found = ids.map((id) => {
    const usual = shapes.features
      .filter((f) => f.properties.direction_id === id)
      .reduce((a, b) => (b.properties.trips > a.properties.trips ? b : a));
    const line = usual.geometry.coordinates.map(([lon, lat]): [number, number] => [lat, lon]);
    const [a, b] = [line[0], line[line.length - 1]];
    const up = b[0] - a[0],
      right = (b[1] - a[1]) * 0.9;
    // A loop ends where it started, so it has no single way.
    const way: RouteDirection["way"] =
      Math.hypot(up, right) < 0.005
        ? null
        : Math.abs(up) > Math.abs(right)
          ? up > 0
            ? "north"
            : "south"
          : right > 0
            ? "east"
            : "west";
    return { id, headsign: usual.properties.headsign, way, line };
  });
  // Rail headsigns are service notes, and some trolleys have one name for both directions.
  const named =
    !train && new Set(found.map((d) => d.headsign?.toUpperCase())).size === found.length;
  return found.map((d) => (named ? d : { ...d, headsign: null }));
}
