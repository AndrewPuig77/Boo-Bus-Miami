import { useEffect, useState } from "react";

import { fetchReportCards, type ReportCards } from "../api";
import { tidyName } from "../format";
import { tr } from "../language";
import { RouteGhostTag } from "./GhostTag";
import { GradeBadge } from "./GradeBadge";
import { RouteBadge } from "./RouteBadge";

const REFRESH_MS = 15 * 60 * 1000;

/** Every route's grade over the last 30 days, worst first. */
export function ReportCardList({ onSelectRoute }: { onSelectRoute: (id: string) => void }) {
  const [cards, setCards] = useState<ReportCards | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      fetchReportCards(controller.signal)
        .then((c) => {
          setCards(c);
          setFailed(false);
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException) return; // aborted on unmount
          console.warn(err);
          setFailed(true);
        });
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, []);

  if (!cards && failed) {
    return (
      <p className="note note--error">
        {tr(
          "Couldn't load report cards. Retrying soon.",
          "No se pudieron cargar los informes. Se reintentará pronto.",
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
