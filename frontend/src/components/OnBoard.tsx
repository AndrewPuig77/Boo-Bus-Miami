import { useEffect, useRef, useState } from "react";

import type { PlanBus, PlanOption } from "../api";
import { clockTime, tidyName } from "../format";
import { tr } from "../language";
import type { Endpoint, Planner } from "../usePlanner";

type OnBus = Extract<Endpoint, { kind: "bus" }>;
type Stop = { stop_id: string; name: string | null; lat: number; lon: number };
const nameOf = (s: Stop) => (s.name ? tidyName(s.name) : s.stop_id);

/** While riding: choose where to get off, and say so once the bus has gone past it. */
export function OnBoard({
  planner,
  from,
  bus,
  option,
}: {
  planner: Planner;
  from: OnBus;
  bus: PlanBus;
  /** The trip on screen. */
  option?: PlanOption;
}) {
  const chosen = bus.stops.find((s) => s.sequence === bus.get_off);
  const ride = option?.legs[0];
  const planned: Stop | undefined = chosen ?? (ride?.type === "bus" ? ride.alight : undefined);
  const last = useRef<Stop | undefined>(undefined);
  const [passed, setPassed] = useState<Stop | null>(null);
  const ahead = (s: Stop) => bus.stops.some((x) => x.stop_id === s.stop_id);
  useEffect(() => {
    if (last.current && !ahead(last.current)) setPassed(last.current);
    last.current = planned && ahead(planned) ? planned : undefined;
  }, [bus, planned?.stop_id]);

  return (
    <div className="on-board">
      {passed && (
        <div className="card got-off" role="status">
          <p>
            {tr("Your bus has passed", "Tu autobús ya pasó por")} <strong>{nameOf(passed)}</strong>.{" "}
            {tr("Did you get off there?", "¿Te bajaste ahí?")}
          </p>
          <button
            type="button"
            className="big-button big-button--main"
            onClick={() =>
              planner.setFrom({
                kind: "place",
                name: nameOf(passed),
                address: "",
                lat: passed.lat,
                lon: passed.lon,
              })
            }
          >
            {tr("Yes, I got off", "Sí, me bajé")}
          </button>
          <button type="button" className="big-button" onClick={() => setPassed(null)}>
            {tr("No, I'm still on it", "No, sigo a bordo")}
          </button>
        </div>
      )}
      <label>
        <strong>{tr("Get off at", "Bajar en")}</strong>
        <select
          className="place__input"
          value={bus.get_off ?? ""}
          onChange={(e) =>
            planner.setFrom({
              ...from,
              get_off: e.target.value ? Number(e.target.value) : undefined,
            })
          }
        >
          <option value="">{tr("Best stop for this trip", "La mejor parada")}</option>
          {bus.stops.map((s) => (
            <option key={s.sequence} value={s.sequence}>
              {clockTime(s.at)} · {nameOf(s)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
