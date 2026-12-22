import { formatAge } from "../freshness";
import { useNow } from "../useLiveVehicles";

/**
 * "12s ago", counting up every second. It ticks on its own, so the map isn't redrawn with it.
 * Screen readers skip it: they would read out every second.
 */
export function Age({ since, clockOffsetMs }: { since: number; clockOffsetMs: number }) {
  const now = useNow(1000) + clockOffsetMs;
  return (
    <span className="age" aria-hidden>
      {formatAge((now - since) / 1000)}
    </span>
  );
}
