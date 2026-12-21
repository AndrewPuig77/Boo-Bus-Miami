import { useEffect } from "react";
import { CircleMarker, useMap } from "react-leaflet";
import type { Vehicle } from "../api";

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
