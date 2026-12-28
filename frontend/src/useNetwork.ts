// What the whole map needs from the server: every route, and how each bus is running.

import { useEffect, useState } from "react";

import { fetchDelays, fetchRoutes, type Route } from "./api";
import { useRefreshed } from "./useRefreshed";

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
  return useRefreshed(fetchDelays, DELAYS_REFRESH_MS).data;
}
