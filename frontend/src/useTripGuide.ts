import { useEffect, useMemo, useRef, useState } from "react";

import type { RideLeg, Vehicle, VehicleDelays } from "./api";
import { finished, guideSteps, vehicleOn, withDelays } from "./guide";
import { journeyKey } from "./ranking";
import { useHere } from "./useHere";
import type { DonePlan, Planner } from "./usePlanner";

/**
 * The trip on the map, and going through it one step at a time.
 * Location moves the guide along; the buttons always work.
 */
export function useTripGuide(
  planner: Planner,
  plan: DonePlan | null,
  vehicles: Map<string, Vehicle>,
  snapshot: VehicleDelays | null,
) {
  const [index, setIndex] = useState<number | null>(null);
  const guiding = index !== null;
  const chosen = plan && planner.selected !== null ? plan.plan.options[planner.selected] : null;
  const option = useMemo(
    () =>
      chosen && guiding
        ? withDelays(chosen, [...vehicles.values()], snapshot?.delays ?? {})
        : chosen,
    [chosen, guiding, vehicles, snapshot],
  );
  useEffect(() => planner.hold(guiding), [guiding]);
  const rides = useMemo(
    () => (option?.legs.filter((l) => l.type === "bus") ?? []) as RideLeg[],
    [option],
  );
  const steps = useMemo(
    () => (option && plan ? guideSteps(option, plan.from, plan.to) : []),
    [option, plan],
  );
  const step = index === null ? null : (steps[index] ?? null);
  const [arrived, setArrived] = useState(false);
  const here = useHere(!!step && !arrived);
  const awaited =
    step?.kind === "board" ? vehicleOn(vehicles.values(), step.ride.trip_id) : undefined;

  const journey = journeyKey(option);
  useEffect(() => setIndex(null), [journey]);
  useEffect(() => {
    if (!guiding) setArrived(false);
  }, [guiding]);
  // Going back means the rider knows better: don't move that step along for them.
  const held = useRef<number | null>(null);
  useEffect(() => {
    if (!here || !step || index === null) return;
    if (held.current === index) return;
    const line = step.kind === "walk" ? [] : step.ride.path;
    if (!finished(step, here, line)) return;
    if (index < steps.length - 1) setIndex(index + 1);
    else setArrived(true);
  }, [here, step, index, steps]);

  return {
    /** The trip as planned. */
    chosen,
    /** The same trip, with live delays while the guide is on. */
    option,
    rides,
    journey,
    guiding,
    steps,
    index,
    step,
    arrived,
    here,
    /** The bus to get on now, if it's on the map. */
    awaited,
    start: () => {
      held.current = null;
      setIndex(0);
    },
    goTo: (next: number) => {
      held.current = index !== null && next < index ? next : null;
      setIndex(next);
    },
    end: () => setIndex(null),
    arrive: () => setArrived(true),
    /** The rider knows better than the GPS: wait for them to say it. */
    notThereYet: () => {
      held.current = index;
      setArrived(false);
    },
  };
}
