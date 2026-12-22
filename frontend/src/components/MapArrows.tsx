import { divIcon } from "leaflet";
import { useState } from "react";
import { Marker, useMap, useMapEvents } from "react-leaflet";

import { arrowsAlong, changeArrow, type Px } from "../arrows";

type Pt = [number, number];
const EVERY_PX = 75;
// The ride's label sits on the line; an arrow under it would only peek out.
const LABEL_PX = 34;
// Dark, so it shows on any route's color.
export const ARROW = "#0f172a";

function arrowIcon(angle: number, color: string, big: boolean) {
  const size = big ? 30 : 22;
  return divIcon({
    className: "path-arrow",
    html: `<svg width="${size}" height="${size}" viewBox="0 0 20 20" style="transform:rotate(${Math.round(angle)}deg)" aria-hidden="true"><path d="M4 2.5 17 10 4 17.5 7.5 10Z" fill="${color}" stroke="#fff" stroke-width="2.2" stroke-linejoin="round" paint-order="stroke"/></svg>`,
    iconSize: [size, size],
  });
}

/** Redraws after the map moves or zooms. */
export function useMapMoves() {
  const [, redraw] = useState(0);
  useMapEvents({
    moveend: () => redraw((n) => n + 1),
    resize: () => redraw((n) => n + 1),
  });
  return useMap();
}

/** Arrowheads showing which way to travel along a line, or from one ride to the next. */
export function MapArrows({
  points,
  color = ARROW,
  change = false,
  label,
}: {
  points: Pt[];
  color?: string;
  change?: boolean;
  label?: Pt;
}) {
  const map = useMapMoves();
  const zoom = map.getZoom();
  const line = points.map((p) => map.project(p, zoom));
  const one = change ? changeArrow(line) : null;
  const near = label && map.project(label, zoom);
  const clear = (a: Px) => !near || Math.hypot(a.x - near.x, a.y - near.y) > LABEL_PX;
  const view = map.getBounds().pad(0.2);
  return (change ? (one ? [one] : []) : arrowsAlong(line, EVERY_PX).filter(clear))
    .map((a) => ({ ...a, at: map.unproject([a.x, a.y], zoom) }))
    .filter((a) => view.contains(a.at))
    .map((a, i) => (
      <Marker
        key={i}
        position={a.at}
        icon={arrowIcon(a.angle, color, change)}
        interactive={false}
        keyboard={false}
        zIndexOffset={change ? 50 : -500}
      />
    ));
}
