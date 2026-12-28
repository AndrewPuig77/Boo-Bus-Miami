import { fetchReportCards } from "../api";
import { tidyName } from "../format";
import { tr } from "../language";
import { useRefreshed } from "../useRefreshed";
import { RouteGhostTag } from "./GhostTag";
import { GradeBadge } from "./GradeBadge";
import { RouteBadge } from "./RouteBadge";

const REFRESH_MS = 15 * 60 * 1000;

/** Every route's grade over the last 30 days, worst first. */
export function ReportCardList({ onSelectRoute }: { onSelectRoute: (id: string) => void }) {
  const { data: cards, failed } = useRefreshed(fetchReportCards, REFRESH_MS);

  if (!cards && failed) {
    return (
      <p className="today__empty">
        {tr(
          "Report cards aren't loading right now. Trying again…",
          "Los informes no cargan por ahora. Intentando de nuevo…",
        )}
      </p>
    );
  }
  if (!cards)
    return <p className="today__empty">{tr("Loading report cards…", "Cargando informes…")}</p>;
  if (cards.routes.length === 0) {
    return (
      <p className="today__empty">
        {tr(
          "Report cards appear once trips have been checked.",
          "Los informes aparecerán cuando se verifiquen los viajes.",
        )}
      </p>
    );
  }
  return (
    <>
      <p className="today__meta">
        {tr("Last", "Últimos")} {cards.days}{" "}
        {tr(
          "days. Grade = average of trips that showed up and stops on time.",
          "días. La nota promedia los viajes realizados y las paradas a tiempo.",
        )}
      </p>
      <ul className="ranking ranking--scroll">
        {cards.routes.map((c) => (
          <li key={c.route_id}>
            <button type="button" onClick={() => onSelectRoute(c.route_id)}>
              <GradeBadge grade={c.grade} />
              <RouteBadge route={c} />
              <span className="ranking__name">
                {c.long_name ? tidyName(c.long_name) : ""} <RouteGhostTag routeId={c.route_id} />
              </span>
              <span
                className="ranking__value"
                title={tr("Trips that showed up", "Viajes realizados")}
              >
                {c.showed_up_pct == null ? "" : `${Math.round(c.showed_up_pct)}%`}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
