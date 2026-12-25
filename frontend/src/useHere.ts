import { useEffect, useState } from "react";

import type { LatLon } from "./api";

export type Here = LatLon & { accuracy: number };

/** Where the rider is, kept up to date only while it's needed. It stays on the phone:
 * sharing a live location is separate, and the rider's choice (see useShare). */
export function useHere(active: boolean): Here | null {
  const [here, setHere] = useState<Here | null>(null);
  useEffect(() => {
    if (!active || !("geolocation" in navigator)) return;
    const id = navigator.geolocation.watchPosition(
      ({ coords }) =>
        setHere({ lat: coords.latitude, lon: coords.longitude, accuracy: coords.accuracy }),
      () => setHere(null),
      { enableHighAccuracy: true, maximumAge: 5_000 },
    );
    return () => {
      navigator.geolocation.clearWatch(id);
      setHere(null);
    };
  }, [active]);
  return here;
}
