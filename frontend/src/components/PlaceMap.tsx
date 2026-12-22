import { useEffect, useState } from "react";
import { divIcon, latLngBounds } from "leaflet";
import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from "react-leaflet";
import { tr } from "../language";
import type { Place } from "../api";

function Pins({
  places,
  selected,
  select,
}: {
  places: Place[];
  selected: Place | null;
  select: (p: Place) => void;
}) {
  const map = useMap();
  const [zoom, setZoom] = useState(map.getZoom());
  useMapEvents({ zoomend: () => setZoom(map.getZoom()) });
  useEffect(() => {
    if (selected) map.setView([selected.lat, selected.lon], 16, { animate: false });
    else if (places.length)
      map.fitBounds(latLngBounds(places.map((p) => [p.lat, p.lon])), {
        padding: [20, 20],
        maxZoom: 15,
        animate: false,
      });
  }, [places, selected, map]);
  const groups: { x: number; y: number; ids: number[] }[] = [];
  places.forEach((p, i) => {
    if (selected && selected !== p) return;
    const pt = map.project([p.lat, p.lon], zoom);
    const group = zoom < 17 && groups.find((g) => Math.hypot(pt.x - g.x, pt.y - g.y) < 40);
    if (group) group.ids.push(i);
    else groups.push({ x: pt.x, y: pt.y, ids: [i] });
  });
  return (
    <>
      {groups.map(({ ids }) => {
        const i = ids[0],
          p = places[i];
        if (ids.length > 1) {
          const label = ids.length + " " + tr("places · zoom in", "lugares · acercar");
          return (
            <Marker
              key={"cluster-" + i}
              position={[p.lat, p.lon]}
              title={label}
              alt={label}
              icon={divIcon({
                className: "place-number place-cluster",
                html: String(ids.length),
                iconSize: [34, 34],
              })}
              eventHandlers={{ click: () => map.setView([p.lat, p.lon], Math.min(18, zoom + 2)) }}
            />
          );
        }
        return (
          <Marker
            key={i}
            position={[p.lat, p.lon]}
            title={p.name + " · " + p.address}
            alt={p.name + " " + p.address}
            icon={divIcon({
              className: "place-number" + (p === selected ? " place-number--active" : ""),
              html: String(i + 1),
              iconSize: [30, 30],
            })}
            zIndexOffset={p === selected ? 1000 : 0}
            eventHandlers={{ click: () => select(p) }}
          />
        );
      })}
    </>
  );
}

export function PlaceMap(props: Parameters<typeof Pins>[0]) {
  return (
    <MapContainer className="place-map" center={[25.76, -80.2]} zoom={11} scrollWheelZoom={false}>
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <Pins {...props} />
    </MapContainer>
  );
}
