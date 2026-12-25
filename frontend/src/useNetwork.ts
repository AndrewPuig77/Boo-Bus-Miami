// What the whole map needs from the server: every route, and how each bus is running.

import { useEffect, useState } from "react";

import { fetchDelays, fetchRoutes, warnUnlessStopped, type Route, type VehicleDelays } from "./api";

const DELAYS_REFRESH_MS = 30_000;

/** Every route, asked for again until it arrives. */
export function useRoutes(): Route[] {
  const [routes, setRoutes] = useState<Route[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    let retry: number | undefined;
    const refresh = () => {
      clearTimeout(retry);
      fetchRoutes(controller.signal)
        .then(setRoutes)
        .catch(() => {
          if (!controller.signal.aborted) retry = window.setTimeout(refresh, 30000);
        });
    };
    refresh();
    window.addEventListener("online", refresh);
    return () => {
      clearTimeout(retry);
      controller.abort();
      window.removeEventListener("online", refresh);
    };
  }, []);
  return routes;
}

/** Disruption warnings must stay visible in both map modes. */
export function useDelays() {
  const [snapshot, setSnapshot] = useState<VehicleDelays | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => fetchDelays(controller.signal).then(setSnapshot).catch(warnUnlessStopped);
    load();
    const timer = window.setInterval(load, DELAYS_REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, []);
  return snapshot;
}
