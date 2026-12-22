import { createContext, useContext } from "react";

import type { GhostReason } from "../api";
import type { Ghosts } from "../ghosts";
import { tr } from "../language";

/** Ghost buses on the road right now, for any screen that names a route or a trip. */
export const GhostContext = createContext<Ghosts>({ byTrip: new Map(), byRoute: new Map() });
export const useGhosts = () => useContext(GhostContext);

export function GhostTag({ count }: { count?: number }) {
  return (
    <strong className="ghost-tag">
      ✕{" "}
      {count === undefined || count === 1
        ? tr("Ghost bus", "Bus fantasma")
        : tr(`${count} ghost buses`, `${count} buses fantasma`)}
    </strong>
  );
}

/** Marks a route in a list when one of its buses is a ghost right now. */
export function RouteGhostTag({ routeId }: { routeId: string }) {
  const route = useGhosts().byRoute.get(routeId);
  return route ? <GhostTag count={route.ghosts} /> : null;
}

/** Why this bus isn't one to wait for, in a sentence. */
export function ghostAdvice(reason: GhostReason) {
  const wait = tr(" Don't wait for it.", " No lo esperes.");
  if (reason === "stopped")
    return tr("Hasn't moved in 30 minutes or more.", "Lleva 30 minutos o más sin moverse.") + wait;
  if (reason === "late")
    return tr("Running 30 minutes late or more.", "Lleva 30 minutos o más de retraso.") + wait;
  return (
    tr("Had a problem and isn't confirmed to be back.", "Tuvo un problema y aún no se confirma.") +
    wait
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
      <GhostTag count={ghosts} />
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
              "Don't wait for the one marked ✕ on the map, even if the grade below is good.",
              "No esperes el marcado con ✕ en el mapa, aunque la nota sea buena.",
            )}
      </span>
    </div>
  );
}
