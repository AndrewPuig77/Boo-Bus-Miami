import { directionName } from "../format";
import { tr } from "../language";
import type { RouteDirection } from "../routeDirections";

/** Buttons for a route's two directions. Pressing the chosen one again shows both. */
export function RouteWays({
  directions,
  chosen,
  onChoose,
}: {
  directions: RouteDirection[];
  chosen: number | null;
  onChoose: (direction: number | null) => void;
}) {
  return (
    <div className="ways" role="group" aria-label={tr("Which direction?", "¿En qué dirección?")}>
      {directions.map((d) => (
        <button
          key={d.id}
          type="button"
          aria-pressed={chosen === d.id}
          onClick={() => onChoose(chosen === d.id ? null : d.id)}
        >
          <span>{directionName(d)}</span>
        </button>
      ))}
    </div>
  );
}
