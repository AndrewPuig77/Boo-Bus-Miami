import type { FollowPath } from "./Follow";
import { journeyKey } from "../ranking";
import { atTime } from "./TripChoice";
import { tr } from "../language";
import { latLngBounds, type PointTuple } from "leaflet";
import { Fragment, useEffect } from "react";
import { CircleMarker, Polyline, Tooltip, useMap } from "react-leaflet";

import { tidyName, type LatLon, type PlanOption, type RideLeg } from "../api";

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

/** Room for the panel, so the trip isn't drawn underneath it. */
function padding(): { paddingTopLeft: PointTuple; paddingBottomRight: PointTuple } {
  const panel = document.querySelector(".panel")?.getBoundingClientRect();
  if (!panel) return { paddingTopLeft: [30, 30], paddingBottomRight: [30, 30] };
  if (document.querySelector(".dock")) {
    return { paddingTopLeft: [28, 78], paddingBottomRight: [28, 38] };
  }
  return { paddingTopLeft: [panel.right + 30, 30], paddingBottomRight: [30, 50] };
}

/** The chosen trip: dashed walks, each ride in its route's color, and where to get on and off. */
export function PlanLayer({ from, to, option, fitSignal, followPath }: Props) {
  const map = useMap();
  const start: Pt = [from.lat, from.lon];
  const end: Pt = [to.lat, to.lon];
  const rides = (option?.legs.filter((l) => l.type === "bus") ?? []) as RideLeg[];

  // Walks join the start, each ride's ends and the destination.
  const walks: Pt[][] = [];
  let at = start;
  for (const r of rides) {
    walks.push([at, [r.board.lat, r.board.lon]]);
    at = [r.alight.lat, r.alight.lon];
  }
  if (rides.length) walks.push([at, end]);

  const key = journeyKey(option);
  useEffect(() => {
    const points: Pt[] = [start, end, ...rides.flatMap((r) => r.path)];
    map.fitBounds(latLngBounds(points), { ...padding(), maxZoom: 16 });
    // Fit when the trip changes or is asked for again, not on every render.
  }, [key, fitSignal, map]);

  return (
    <>
      {walks.map((w, i) => (
        <Polyline
          key={`walk-${i}`}
          positions={w}
          interactive={false}
          pathOptions={{ color: "#475569", weight: 4, dashArray: "2 8", lineCap: "round" }}
        />
      ))}
      {rides.map((r) => {
        const full =
          followPath?.tripId === r.trip_id && followPath.points.length >= 2 ? followPath : null;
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
                  positions={r.path}
                  interactive={false}
                  pathOptions={{ color: "#ffffff", weight: 9, opacity: 0.9 }}
                />
                <Polyline
                  positions={r.path}
                  interactive={false}
                  pathOptions={{ color, weight: 5 }}
                />
              </>
            )}
            {(["board", "alight"] as const).map((end) => (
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
    </>
  );
}
