import type { FollowPath } from "./Follow";
import { journeyKey } from "../ranking";
import { atTime } from "./TripChoice";
import { tr } from "../language";
import { latLngBounds, type PointTuple } from "leaflet";
import { divIcon } from "leaflet";
import { Fragment, useEffect } from "react";
import { CircleMarker, Marker, Polyline, Tooltip, useMap } from "react-leaflet";

import { markerName, tidyName, type LatLon, type PlanOption, type RideLeg } from "../api";
import { useRidePaths } from "../ridePaths";
import { useWalks, walkKey, walkLegs } from "../walks";
import { MapArrows } from "./MapArrows";
import { MapTags, type PlaceTag } from "./MapTags";
import { isTrain, markerHtml } from "./ModeIcon";

interface Props {
  from: LatLon;
  to: LatLon;
  option: PlanOption | null;
  /** Bumped to zoom the map to the trip again. */
  fitSignal: number;
  followPath?: FollowPath | null;
}

type Pt = [number, number];

const START = "#2563eb";
const END = "#0f172a";
const WALK = "#1d6ff2";

/** Room for the panel, so the trip isn't drawn underneath it. */
function padding(): { paddingTopLeft: PointTuple; paddingBottomRight: PointTuple } {
  const panel = document.querySelector(".panel")?.getBoundingClientRect();
  if (!panel) return { paddingTopLeft: [30, 30], paddingBottomRight: [30, 30] };
  if (document.querySelector(".dock")) {
    return { paddingTopLeft: [28, 78], paddingBottomRight: [28, 38] };
  }
  return { paddingTopLeft: [panel.right + 30, 30], paddingBottomRight: [30, 50] };
}

/** The ride's icon and number, halfway along its line. */
function rideLabel(r: RideLeg, color: string) {
  // Its long name would cover a short ride, and the icon is enough.
  const metrorail = r.route_type === 1 || r.route_type === 2;
  return divIcon({
    className: "vehicle-marker",
    html: markerHtml(isTrain(r.route_type), metrorail ? "" : markerName(r.route), color),
    iconSize: [0, 0],
  });
}

const routeLabelHere = (r: RideLeg) =>
  r.route_type === 3 && /^\d/.test(markerName(r.route))
    ? tr("bus ", "autobús ") + markerName(r.route)
    : markerName(r.route);

/** The chosen trip: dotted walks, each ride in its route's color, and where to get on and off. */
export function PlanLayer({ from, to, option, fitSignal, followPath }: Props) {
  const map = useMap();
  const start: Pt = [from.lat, from.lon];
  const end: Pt = [to.lat, to.lon];
  const rides = (option?.legs.filter((l) => l.type === "bus") ?? []) as RideLeg[];

  const legs = walkLegs(option, from, to);
  const known = useWalks(legs);
  const lineOf = useRidePaths(rides);
  const walks = legs.map((leg) => {
    const path = known.get(walkKey(leg))?.path;
    const ends: [Pt, Pt] = [
      [leg.from.lat, leg.from.lon],
      [leg.to.lat, leg.to.lon],
    ];
    return { ...leg, real: !!path, points: path ? [ends[0], ...path, ends[1]] : ends };
  });

  // Where to get on and off, in words. The destination and getting off matter most.
  const tags: PlaceTag[] = [{ at: end, text: tr("Destination", "Destino") }];
  for (const r of rides)
    tags.push({ at: [r.alight.lat, r.alight.lon], text: tr("Get off here", "Baja aquí") });
  for (const r of rides)
    if (!r.on_board)
      tags.push({
        at: [r.board.lat, r.board.lon],
        text: tr("Get on ", "Sube a ") + routeLabelHere(r),
      });

  const key = journeyKey(option);
  useEffect(() => {
    const points: Pt[] = [start, end, ...rides.flatMap((r) => r.path)];
    map.fitBounds(latLngBounds(points), { ...padding(), maxZoom: 16 });
    // Fit when the trip changes or is asked for again, not on every render.
  }, [key, fitSignal, map]);

  return (
    <>
      {walks.map((w, i) =>
        w.real ? (
          <Fragment key={`walk-${i}`}>
            {/* Round blue dots with a white edge, like the walking trail in other map apps. */}
            <Polyline
              positions={w.points}
              interactive={false}
              pathOptions={{ color: "#fff", weight: 13, dashArray: "0.1 14", lineCap: "round" }}
            />
            <Polyline
              positions={w.points}
              interactive={false}
              pathOptions={{ color: WALK, weight: 8.5, dashArray: "0.1 14", lineCap: "round" }}
            />
          </Fragment>
        ) : (
          <Polyline
            key={`walk-${i}-rough`}
            positions={w.points}
            interactive={false}
            pathOptions={{ color: "#475569", weight: 4, dashArray: "2 8", lineCap: "round" }}
          />
        ),
      )}
      {walks.map((w, i) => (
        <MapArrows
          key={`walk-arrows-${i}`}
          points={w.points}
          color={WALK}
          // Walks from one ride to the next; the first and last are to and from places.
          change={rides.some((r) => r.board === w.to) && rides.some((r) => r.alight === w.from)}
        />
      ))}
      {rides.map((r) => {
        const full =
          followPath?.tripId === r.trip_id && followPath.points.length >= 2 ? followPath : null;
        const line = lineOf(r);
        const middle = line[Math.floor((line.length - 1) / 2)];
        const color = full ? "#0759c7" : `#${r.route.color ?? "334155"}`;
        return (
          <Fragment key={r.trip_id}>
            {full ? (
              <Fragment key="full">
                <Polyline
                  pane="follow-route"
                  positions={full.points}
                  interactive={false}
                  pathOptions={{ color: "#fff", weight: 10, opacity: 0.95 }}
                />
                <Polyline
                  pane="follow-route"
                  positions={full.points}
                  interactive={false}
                  pathOptions={{
                    color,
                    weight: 6,
                    dashArray: full.approximate ? "8 8" : undefined,
                  }}
                />
              </Fragment>
            ) : (
              <>
                <Polyline
                  positions={line}
                  interactive={false}
                  pathOptions={{ color: "#ffffff", weight: 9, opacity: 0.9 }}
                />
                <Polyline positions={line} interactive={false} pathOptions={{ color, weight: 5 }} />
              </>
            )}
            <MapArrows points={full ? full.points : line} label={middle} />
            {middle && (
              <Marker
                position={middle}
                icon={rideLabel(r, color)}
                interactive={false}
                keyboard={false}
              />
            )}
            {(r.on_board ? (["alight"] as const) : (["board", "alight"] as const)).map((end) => (
              <CircleMarker
                key={end}
                center={[r[end].lat, r[end].lon]}
                radius={7}
                bubblingMouseEvents={false}
                pathOptions={{ color, weight: 3, fillColor: "#ffffff", fillOpacity: 1 }}
              >
                <Tooltip direction="top" offset={[0, -6]}>
                  {end === "board" ? tr("Get on", "Sube") : tr("Get off", "Baja")} {tr("at", "en")}{" "}
                  {atTime(r[end].at, r)}
                  <br />
                  {r[end].name ? tidyName(r[end].name) : r[end].stop_id}
                </Tooltip>
              </CircleMarker>
            ))}
          </Fragment>
        );
      })}
      <CircleMarker
        center={start}
        radius={8}
        interactive={false}
        pathOptions={{ color: "#ffffff", weight: 3, fillColor: START, fillOpacity: 1 }}
      />
      <CircleMarker
        center={end}
        radius={9}
        bubblingMouseEvents={false}
        pathOptions={{ color: "#ffffff", weight: 3, fillColor: END, fillOpacity: 1 }}
      >
        <Tooltip direction="top" offset={[0, -6]}>
          {tr("Destination", "Destino")}
        </Tooltip>
      </CircleMarker>
      <MapTags
        tags={tags}
        avoid={[
          start,
          ...rides.map((r) => {
            const line = lineOf(r);
            return line[Math.floor((line.length - 1) / 2)] ?? start;
          }),
        ]}
      />
    </>
  );
}
