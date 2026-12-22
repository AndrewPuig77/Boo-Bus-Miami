import { useEffect } from "react";
import { useMap } from "react-leaflet";

import type { LatLon } from "../api";

/** Zooms to the bus the rider just chose, in the part of the map the panel leaves free. */
export function BusFocus({ at }: { at: LatLon | null }) {
  const map = useMap();
  useEffect(() => {
    if (!at) return;
    // The panel is sliding to half the screen; measure it once it's there.
    const timer = window.setTimeout(() => {
      const box = map.getContainer().getBoundingClientRect();
      const panel = document.querySelector(".panel")?.getBoundingClientRect();
      const phone = !!document.querySelector(".dock");
      map.fitBounds(
        [
          [at.lat, at.lon],
          [at.lat, at.lon],
        ],
        {
          maxZoom: 16,
          paddingTopLeft: [!phone && panel ? panel.right - box.left : 0, 60],
          paddingBottomRight: [0, phone && panel ? Math.max(0, box.bottom - panel.top) : 0],
          animate: !matchMedia("(prefers-reduced-motion: reduce)").matches,
        },
      );
    }, 350);
    return () => window.clearTimeout(timer);
  }, [at, map]);
  return null;
}
