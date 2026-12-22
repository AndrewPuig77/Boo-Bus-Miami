import { createContext, useContext } from "react";

import type { GhostReason } from "../api";
import type { Ghosts } from "../ghosts";
import { tr } from "../language";

/** Ghost buses on the road right now, for any screen that names a route or a trip. */
export const GhostContext = createContext<Ghosts>({
  byTrip: new Map(),
  byRoute: new Map(),
  notMoving: new Set(),
});
export const useGhosts = () => useContext(GhostContext);

/** What's wrong with this bus, in plain words. Riders never see the word "ghost". */
export function GhostTag({ reason }: { reason: GhostReason }) {
  return (
    <strong className="ghost-tag">
      ✕{" "}
      {reason === "stopped"
        ? tr("Not moving 30+ min", "Sin moverse 30+ min")
        : reason === "late"
          ? tr("Very late", "Muy tarde")
          : tr("May not come", "Podría no pasar")}
    </strong>
  );
}

function ProblemCount({ count }: { count: number }) {
  return (
    <strong className="ghost-tag">
      ✕{" "}
      {count === 1
        ? tr("1 bus problem", "1 bus con problema")
        : tr(`${count} bus problems`, `${count} buses con problemas`)}
    </strong>
  );
}

/** Marks a route in a list when one of its buses has a problem right now. */
export function RouteGhostTag({ routeId }: { routeId: string }) {
  const route = useGhosts().byRoute.get(routeId);
  return route ? <ProblemCount count={route.ghosts} /> : null;
}

/** What it means for someone waiting, in a sentence or two. */
export function ghostAdvice(reason: GhostReason) {
  if (reason === "stopped")
    return tr(
      "Hasn't moved in 30 minutes or more. Don't wait for it.",
      "Lleva 30 minutos o más sin moverse. No lo esperes.",
    );
  if (reason === "late")
    return tr(
      "Running 30 minutes late or more. The next bus may come first.",
      "Lleva 30 minutos o más de retraso. El siguiente podría llegar antes.",
    );
  return tr(
    "It had a problem, and we can't tell if it's running again. Don't wait for it.",
    "Tuvo un problema y no sabemos si ya funciona. No lo esperes.",
  );
}

/** A softer warning: about a third of these buses get going again within a few minutes. */
export function notMovingAdvice() {
  return tr(
    "Hasn't moved in 15 minutes or more. It may be very late, so check the next one.",
    "Lleva 15 minutos o más sin moverse. Puede tardar mucho; revisa el siguiente.",
  );
}

/** Above a route's report card: what's wrong now matters more than how it usually does. */
export function RouteGhostWarning({ routeId }: { routeId: string }) {
  const route = useGhosts().byRoute.get(routeId);
  if (!route) return null;
  const { ghosts, running } = route;
  const all = ghosts >= running;
  return (
    <div className="ghost-now" role="status">
      <ProblemCount count={ghosts} />
      <strong>
        {all
          ? tr("Avoid this route right now.", "Evita esta ruta por ahora.")
          : tr(
              `${ghosts} of ${running} buses on this route ${ghosts === 1 ? "has" : "have"} a problem right now.`,
              `${ghosts} de ${running} buses de esta ruta ${ghosts === 1 ? "tiene" : "tienen"} un problema ahora.`,
            )}
      </strong>
      <span>
        {all
          ? tr(
              "No bus we can see on it is running normally, even if its grade below is good.",
              "Ningún bus que vemos funciona con normalidad, aunque su nota sea buena.",
            )
          : tr(
              "Before you wait, look for the one marked ✕ on the map, even if the grade below is good.",
              "Antes de esperar, busca el marcado con ✕ en el mapa, aunque la nota sea buena.",
            )}
      </span>
    </div>
  );
}
