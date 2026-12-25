import type { LatLon } from "../api";
import { tr } from "../language";
import { streetStop } from "../ranking";
import { feetOrMiles, noPath, useWalks, walkKey } from "../walks";

/** How far a walk really is, once its path is known. */
export function WalkDistance({ from, to }: { from: LatLon; to: LatLon }) {
  const walk = useWalks([{ from, to }]).get(walkKey({ from, to }));
  return walk ? <span className="steps__time"> · {feetOrMiles(walk.distance_m)}</span> : null;
}

/** What the map can't show. Google Maps is only for a walk we have no path for. */
export function WalkReview({
  from,
  to,
  night,
}: {
  from: LatLon;
  to: LatLon & { name?: string | null };
  night: boolean;
}) {
  useWalks([{ from, to }]);
  const url =
    "https://www.google.com/maps/dir/?api=1&travelmode=walking&origin=" +
    from.lat +
    "," +
    from.lon +
    "&destination=" +
    to.lat +
    "," +
    to.lon;
  return (
    <div>
      {night && streetStop(to.name) && (
        <span>
          {tr(
            "Avenue or boulevard stop · check the crossing.",
            "Parada en avenida o bulevar · revisa el cruce.",
          )}{" "}
        </span>
      )}
      {noPath({ from, to }) && (
        <a className="walk-review" href={url} target="_blank" rel="noreferrer">
          {tr("See this walk in Google Maps", "Ver esta caminata en Google Maps")} ↗
        </a>
      )}
    </div>
  );
}
