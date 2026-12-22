import { useEffect, useState } from "react";

import { clockTime, fetchPlan, type Plan, type PlanOption } from "../api";
import { tr } from "../language";
import { MAX_WALK_MIN, rank, timing, walkMinutes } from "../ranking";
import type { Planner, PlanState } from "../usePlanner";
import { useWalks, walkKey } from "../walks";

// The same easy pace the server plans with.
const WALK_SPEED_MS = 1.2;

type Done = Extract<PlanState, { status: "done" }>;
type Found = { kind: "looking" } | { kind: "failed" } | { kind: "none" } | Offer;
interface Offer {
  kind: "found";
  option: PlanOption;
  walk: number;
}

/** The trip with the least walking, among those a longer walk makes possible. */
export function leastWalk(plan: Plan): PlanOption | undefined {
  return [...plan.options].sort(
    (a, b) => walkMinutes(a) - walkMinutes(b) || timing(a).arrive - timing(b).arrive,
  )[0];
}

/** No trips nearby: says whether walking farther opens one, and how far that is. */
export function LongerWalk({ planner, state }: { planner: Planner; state: Done }) {
  const p = planner.preferences;
  const [found, setFound] = useState<Found>({ kind: "looking" });
  const [attempt, setAttempt] = useState(0);
  // Look once per search. The planner refreshes on its own every 30 seconds.
  const search = JSON.stringify([state.from, state.to, p.transit, p.accessible]);

  useEffect(() => {
    const controller = new AbortController();
    const prefs = { ...p, walk: MAX_WALK_MIN, far: true };
    setFound({ kind: "looking" });
    fetchPlan(state.from, state.to, prefs, controller.signal)
      .then((raw) => {
        const option = leastWalk(rank(raw, prefs));
        setFound(option ? { kind: "found", option, walk: walkMinutes(option) } : { kind: "none" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setFound({ kind: "failed" });
      });
    return () => controller.abort();
  }, [search, attempt]);

  // Only from a real walking path: a straight line could cross a canal or the bay.
  const whole = useWalks([{ from: state.from, to: state.to }]).get(
    walkKey({ from: state.from, to: state.to }),
  );
  const onFoot = whole && Math.ceil(whole.distance_m / WALK_SPEED_MS / 60);
  return (
    <section className="card longer-walk" role="status">
      {found.kind === "looking" && (
        <p>{tr("Checking if a longer walk would work…", "Buscando opciones con más caminata…")}</p>
      )}
      {found.kind === "failed" && (
        <p>
          {tr("Couldn't check longer walks.", "No se pudo buscar con más caminata.")}{" "}
          <button type="button" className="link-button" onClick={() => setAttempt((n) => n + 1)}>
            {tr("Try again", "Reintentar")}
          </button>
        </p>
      )}
      {found.kind === "none" && (
        <p>
          {tr(
            "We also checked up to an hour of walking and found no trip leaving soon.",
            "También buscamos con hasta una hora a pie y no hay viajes pronto.",
          )}
        </p>
      )}
      {found.kind === "found" && (
        <>
          <h3>{tr("Willing to walk more?", "¿Puedes caminar más?")}</h3>
          <p>
            {tr("With about", "Con unos")}{" "}
            <strong>
              {found.walk} {tr("min of walking", "min a pie")}
            </strong>
            {tr(" in total, you'd arrive around ", " en total, llegarías sobre las ")}
            <strong>{clockTime(new Date(timing(found.option).arrive).toISOString())}</strong>
          </p>
          <button
            type="button"
            className="big-button big-button--main"
            // A little over, so similar trips show too.
            onClick={() => planner.walkFarther(Math.min(MAX_WALK_MIN, found.walk + 10))}
          >
            {tr("Show trips with more walking", "Ver viajes con más caminata")}
          </button>
        </>
      )}
      {!p.accessible && !state.plan.bus && !!onFoot && onFoot <= MAX_WALK_MIN && (
        <p>
          {tr("Walking the whole way takes about", "Todo el camino a pie son unos")} {onFoot} min.
        </p>
      )}
    </section>
  );
}
