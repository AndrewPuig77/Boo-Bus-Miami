import { useEffect, useMemo, useState } from "react";

import { fetchShapes, warnUnlessStopped, type Route, type ShapeCollection } from "./api";
import { isTrain } from "./components/ModeIcon";
import { routeDirections } from "./routeDirections";

export function routeFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get("route");
}

/** The route being browsed: its line on the map, its directions and the page's address. */
export function useRouteChoice(routes: Route[]) {
  // Only explicit route links (including notifications) filter the map on startup.
  const [id, choose] = useState(() => routeFromUrl() ?? "");
  const [shapes, setShapes] = useState<ShapeCollection | null>(null);
  // Both ways until the rider picks one.
  const [direction, setDirection] = useState<number | null>(null);
  useEffect(() => setDirection(null), [id]);

  // A linked route that no longer exists would show an empty map.
  useEffect(() => {
    if (routes.length && id && !routes.some((r) => r.route_id === id)) choose("");
  }, [routes, id]);

  // Keep route selections shareable and reversible with the browser's Back button.
  useEffect(() => {
    const url = new URL(window.location.href);
    if ((url.searchParams.get("route") ?? "") !== id) {
      if (id) url.searchParams.set("route", id);
      else url.searchParams.delete("route");
      window.history.pushState(null, "", url);
    }
  }, [id]);
  useEffect(() => {
    const onPop = () => choose(routeFromUrl() ?? "");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    setShapes(null);
    if (!id) return;
    const controller = new AbortController();
    fetchShapes(id, controller.signal).then(setShapes).catch(warnUnlessStopped);
    return () => controller.abort();
  }, [id]);

  const byId = useMemo(() => new Map(routes.map((r) => [r.route_id, r])), [routes]);
  const route = byId.get(id);
  const directions = useMemo(
    () => (shapes ? routeDirections(shapes, isTrain(route?.route_type)) : []),
    [shapes, route],
  );
  const oneWay =
    directions.length === 1 ? directions[0] : directions.find((d) => d.id === direction);
  return { id, choose, route, byId, shapes, directions, direction, setDirection, oneWay };
}
