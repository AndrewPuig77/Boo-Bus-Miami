import type { ComponentProps } from "react";

import type { PlanOption, RideLeg } from "../api";
import { minutes, toward } from "../format";
import { tr } from "../language";
import { journeyKey, timing } from "../ranking";
import { tripAlerts } from "../tripWarnings";
import type { Planner } from "../usePlanner";
import { ScoreDetails, TripSummary } from "./TripChoice";
import { Steps } from "./TripSteps";

type Summary = ComponentProps<typeof TripSummary>;

/** One trip in full: when, how to do it, and what can be done with it. */
export function OpenTrip({
  planner,
  state,
  option,
  best,
  lost,
  onGuide,
  onShowOnMap,
  onFollow,
}: {
  planner: Planner;
  state: Extract<Planner["state"], { status: "done" }>;
  option: PlanOption;
  best: Summary["best"];
  lost: Summary["lost"];
  onGuide: () => void;
  onShowOnMap: () => void;
  onFollow: () => void;
}) {
  const ride = option.legs.find((l): l is RideLeg => l.type === "bus");
  // Getting on: from here the trip counts down the stops.
  const canBoard = !state.savedAt && ride && !ride.on_board && ride.live.status === "tracking";
  return (
    <article className="card trip trip--open" data-key={journeyKey(option)}>
      <div className="trip__head">
        <TripSummary option={option} best={best} lost={lost} view="open" />
      </div>
      <div className="trip__body">
        <strong>
          {tr("Trip time", "Duración")} ·{" "}
          {minutes((timing(option).arrive - timing(option).leave) / 1000)}
        </strong>
        {(lost ? [] : tripAlerts(option)).map((n) => (
          <p key={n.text} className={n.tone === "warn" ? "trip__alert--warn" : "trip__alert--good"}>
            {n.text}
          </p>
        ))}
        <Steps
          option={option}
          from={state.from}
          to={state.to}
          night={planner.preferences.night}
          pace={planner.preferences.pace}
        />
        <button type="button" className="big-button big-button--main" onClick={onGuide}>
          {tr("Start trip guide", "Empezar guía del viaje")}
        </button>
        <button type="button" className="big-button" onClick={onShowOnMap}>
          {tr("Show on map", "Ver en el mapa")}
        </button>
        {canBoard && (
          <button
            type="button"
            className="big-button"
            onClick={() =>
              planner.setFrom({
                kind: "bus",
                trip_id: ride.trip_id,
                route: { ...ride.route, route_type: ride.route_type },
                toward: toward(ride),
                lat: ride.board.lat,
                lon: ride.board.lon,
                get_off: ride.alight.sequence,
              })
            }
          >
            {ride.route_type === 3
              ? tr("I'm on this bus now", "Ya voy en este autobús")
              : tr("I'm on this train now", "Ya voy en este tren")}
          </button>
        )}
        {!state.savedAt && option.legs.some((l) => l.type === "bus" && l.route_type === 3) && (
          <button className="saved-row" onClick={onFollow}>
            {tr("Follow my bus", "Seguir mi autobús")}
          </button>
        )}
        <ScoreDetails option={option} />
      </div>
    </article>
  );
}
