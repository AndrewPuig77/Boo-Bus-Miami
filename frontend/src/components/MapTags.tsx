import { divIcon } from "leaflet";
import { Marker } from "react-leaflet";

import { around, placeTags } from "../journey";
import { useMapMoves } from "./MapArrows";

type Pt = [number, number];
export interface PlaceTag {
  at: Pt;
  text: string;
}

const safe = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Words beside a trip's key places, most important first, wherever they fit. */
export function MapTags({ tags, avoid }: { tags: PlaceTag[]; avoid: Pt[] }) {
  const map = useMapMoves();
  const size = map.getSize();
  const px = (p: Pt) => map.latLngToContainerPoint(p);
  const box = map.getContainer().getBoundingClientRect();
  // Keep clear of the status bar and buttons at the top and the panel over the map.
  const top = Math.max(
    8,
    ...[...document.querySelectorAll(".status-bar, .map-actions")]
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.top - box.top < 200)
      .map((r) => r.bottom - box.top + 6),
  );
  const view = { x: 6, y: top, width: size.x - 12, height: size.y - top - 40 };
  const buttons = [...document.querySelectorAll(".near-me")].map((e) => {
    const r = e.getBoundingClientRect();
    return { x: r.left - box.left, y: r.top - box.top, width: r.width, height: r.height };
  });
  const taken = [
    ...buttons,
    ...tags.map((t) => around(px(t.at), 20)),
    ...avoid.map((p) => around(px(p), 52)),
  ];
  const spots = placeTags(
    tags.map((t) => ({ at: px(t.at), text: t.text })),
    taken,
    view,
  );
  return spots.map(
    (spot, i) =>
      spot && (
        <Marker
          key={i}
          position={map.containerPointToLatLng([spot.x, spot.y])}
          icon={divIcon({
            className: "map-tag",
            html: `<span style="width:${spot.width}px">${safe(tags[i].text)}</span>`,
            iconSize: [spot.width, spot.height],
            iconAnchor: [0, 0],
          })}
          interactive={false}
          keyboard={false}
          zIndexOffset={400}
        />
      ),
  );
}
