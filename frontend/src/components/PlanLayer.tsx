import type { FollowPath } from "./Follow";
import { journeyKey } from "../ranking";
import { atTime } from "./TripChoice";
import { tr } from "../language";
import { latLngBounds, type PointTuple } from "leaflet";
import { divIcon } from "leaflet";
import { Fragment, useEffect, useRef } from "react";
import { Circle, CircleMarker, Marker, Polyline, Tooltip, useMap } from "react-leaflet";

import type { LatLon, PlanOption, RideLeg } from "../api";
import { markerName, tidyName } from "../format";
import { metres, type GuideStep } from "../guide";
import { isPale } from "../rideColors";
import { useRidePaths } from "../ridePaths";
import type { Here } from "../useHere";
import { useWalks, walkKey, walkLegs } from "../walks";
import { WALK_COLOR as WALK } from "./Guide";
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
  /** The step being done: the map zooms to it, and finished parts fade. */
  step?: GuideStep | null;
  /** The rider, while the guide is on. */
  here?: Here | null;
  /** The bus being waited for. */
  bus?: LatLon;
}

type Pt = [number, number];

const START = "#2563eb";
const END = "#0f172a";

/** Room for the panel, so the trip isn't drawn underneath it. */
function padding(): { paddingTopLeft: PointTuple; paddingBottomRight: PointTuple } {
  const panel = document.querySelector(".panel")?.getBoundingClientRect();
  if (!panel) return { paddingTopLeft: [30, 30], paddingBottomRight: [30, 30] };
  if (document.querySelector(".dock")) {
    const guide = document.querySelector(".guide-spot")?.getBoundingClientRect().height ?? 0;
    return { paddingTopLeft: [28, guide ? 140 : 78], paddingBottomRight: [28, 38 + guide] };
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
export function PlanLayer({ from, to, option, fitSignal, followPath, step, here, bus }: Props) {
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
  const arriving: PlaceTag = { at: end, text: tr("Destination", "Destino") };
  const gettingOff = (r: RideLeg): PlaceTag => ({
    at: [r.alight.lat, r.alight.lon],
    text: tr("Get off here", "Baja aquí"),
  });
  const gettingOn = (r: RideLeg): PlaceTag => ({
    at: [r.board.lat, r.board.lon],
    text: tr("Get on ", "Sube a ") + routeLabelHere(r),
  });
  // In the guide only the place this step ends at is named.
  const tags: PlaceTag[] = !step
    ? [arriving, ...rides.map(gettingOff), ...rides.filter((r) => !r.on_board).map(gettingOn)]
    : step.kind === "ride"
      ? [gettingOff(step.ride)]
      : step.kind === "board"
        ? [gettingOn(step.ride)]
        : [step.next ? gettingOn(step.next) : arriving];

  // Parts of the trip already done fade behind the current one.
  const early = rides[0]?.on_board ? 1 : 0;
  const shade = (part: number) => (step && part < step.part ? 0.3 : 1);
  const stepLine: Pt[] = !step
    ? []
    : step.kind === "walk"
      ? (walks[step.part / 2 - early]?.points ?? [])
      : step.kind === "board"
        ? [[step.ride.board.lat, step.ride.board.lon]]
        : lineOf(rides[(step.part - 1) / 2] ?? step.ride);
  // The real path can arrive a moment after the step does.
  // Waiting: show the bus with the stop, and move closer only once it's nearly there.
  const away = step?.kind === "board" && bus ? metres(bus, step.ride.board) : Infinity;
  const zoom = away < 600 ? "close" : away < 4000 ? "coming" : "";
  if (bus && zoom) stepLine.push([bus.lat, bus.lon]);
  const stepKey = step ? `${step.kind}${step.part}:${stepLine.length}${zoom}` : "";

  const key = journeyKey(option);
  const line = useRef(stepLine);
  line.current = stepLine;
  useEffect(() => {
    if (!line.current.length) return;
    const guide = document.querySelector(".guide-spot");
    let room = 0;
    const fit = () => {
      room = guide?.clientHeight ?? 0;
      map.fitBounds(latLngBounds(line.current), {
        ...padding(),
        maxZoom: 17,
        animate: !matchMedia("(prefers-reduced-motion: reduce)").matches,
      });
    };
    fit();
    if (!guide) return;
    // A warning makes the guide taller, and it would cover the stop.
    const observer = new ResizeObserver(() => {
      if (guide.clientHeight > room + 30) fit();
    });
    observer.observe(guide);
    return () => observer.disconnect();
  }, [stepKey, map]);
  useEffect(() => {
    if (step) return;
    const points: Pt[] = [start, end, ...rides.flatMap((r) => r.path)];
    map.fitBounds(latLngBounds(points), { ...padding(), maxZoom: 16 });
    // Fit when the trip changes or is asked for again, not on every render.
  }, [key, fitSignal, !step, map]);

  return (
    <>
      {walks.map((w, i) =>
        w.real ? (
          <Fragment key={`walk-${i}`}>
            {/* Round blue dots with a white edge, like the walking trail in other map apps. */}
            <Polyline
              positions={w.points}
              interactive={false}
              pathOptions={{
                color: "#fff",
                weight: 13,
                dashArray: "0.1 14",
                lineCap: "round",
                opacity: shade(2 * (i + early)),
              }}
            />
            <Polyline
              positions={w.points}
              interactive={false}
              pathOptions={{
                color: WALK,
                weight: 8.5,
                dashArray: "0.1 14",
                lineCap: "round",
                opacity: shade(2 * (i + early)),
              }}
            />
          </Fragment>
        ) : (
          <Polyline
            key={`walk-${i}-rough`}
            positions={w.points}
            interactive={false}
            pathOptions={{
              color: "#475569",
              weight: 4,
              dashArray: "2 8",
              lineCap: "round",
              opacity: shade(2 * (i + early)),
            }}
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
      {rides.map((r, i) => {
        const opacity = shade(2 * i + 1);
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
                  pathOptions={{
                    color: isPale(r.route.color ?? "334155") ? "#334155" : "#ffffff",
                    weight: 9,
                    opacity: 0.9 * opacity,
                  }}
                />
                <Polyline
                  positions={line}
                  interactive={false}
                  pathOptions={{ color, weight: 5, opacity }}
                />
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
      {here && (
        <>
          <Circle
            center={[here.lat, here.lon]}
            radius={here.accuracy}
            pathOptions={{ color: START, weight: 1, fillOpacity: 0.08 }}
            interactive={false}
          />
          <CircleMarker
            center={[here.lat, here.lon]}
            radius={9}
            interactive={false}
            pathOptions={{ color: "#ffffff", weight: 3, fillColor: START, fillOpacity: 1 }}
          />
        </>
      )}
      <MapTags
        tags={tags}
        avoid={[
          start,
          ...(bus ? [[bus.lat, bus.lon] as Pt] : []),
          ...rides.map((r) => {
            const line = lineOf(r);
            return line[Math.floor((line.length - 1) / 2)] ?? start;
          }),
        ]}
      />
    </>
  );
}
