import { useEffect, useState } from "react";
import { CircleMarker, useMap } from "react-leaflet";

import { fetchTrip, type Vehicle } from "../api";

export interface FollowPath {
  tripId: string;
  points: [number, number][];
  approximate: boolean;
}

// A vehicle may still be approaching the passenger's first stop. Fetch its entire
// scheduled shape once per departure, independently of the vehicle popup.
export function useFollowPath(tripId?: string) {
  const [path, setPath] = useState<FollowPath | null>(null);
  useEffect(() => {
    setPath(null);
    if (!tripId) return;
    const controller = new AbortController();
    let retry: number | undefined;
    const load = async () => {
      try {
        const trip = await fetchTrip(tripId, controller.signal);
        if (controller.signal.aborted || trip.trip_id !== tripId) return;
        const coords = trip.shape?.coordinates;
        const exact = coords && coords.length >= 2;
        const points = exact
          ? coords.map(([lon, lat]): [number, number] => [lat, lon])
          : (trip.stop_path ?? []);
        setPath({ tripId, points, approximate: !exact });
      } catch {
        if (!controller.signal.aborted) {
          setPath({ tripId, points: [], approximate: true });
          retry = window.setTimeout(load, 30000);
        }
      }
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(retry);
    };
  }, [tripId]);
  return path?.tripId === tripId ? path : null;
}

export function Follow({ vehicle }: { vehicle?: Vehicle }) {
  const map = useMap();
  useEffect(() => {
    const observer = new ResizeObserver(() => map.invalidateSize({ pan: true, animate: false }));
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [map]);
  useEffect(() => {
    if (vehicle)
      map.setView([vehicle.lat, vehicle.lon], Math.max(15, map.getZoom()), { animate: false });
  }, [map, vehicle?.lat, vehicle?.lon]);
  return vehicle ? (
    <CircleMarker
      center={[vehicle.lat, vehicle.lon]}
      radius={17}
      pathOptions={{ color: "#0f766e", fillOpacity: 0.12 }}
      interactive={false}
    />
  ) : null;
}
