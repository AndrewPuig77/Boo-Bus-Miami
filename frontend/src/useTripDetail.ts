import { useEffect, useState } from "react";

import { fetchTrip, type TripDetail } from "./api";

const TRIP_REFRESH_MS = 30_000;

/** The open bus's trip: fetched when its popup opens, refreshed while it stays open. */
export function useTripDetail(tripId: string | null): {
  detail: TripDetail | null;
  failed: boolean;
} {
  const [detail, setDetail] = useState<TripDetail | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setDetail(null);
    setFailed(false);
    if (!tripId) return;
    const controller = new AbortController();
    const load = () =>
      fetchTrip(tripId, controller.signal)
        .then((d) => {
          setDetail(d);
          setFailed(false);
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException) return; // aborted: the popup closed
          console.warn(err);
          setFailed(true);
        });
    load();
    const id = window.setInterval(load, TRIP_REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(id);
    };
  }, [tripId]);
  return { detail, failed };
}
