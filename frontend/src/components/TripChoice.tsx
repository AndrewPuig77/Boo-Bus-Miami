import {
  clockTime,
  delayText,
  routeLabel,
  type LatLon,
  type PlanOption,
  type RideLeg,
} from "../api";
import { tr } from "../language";
import { delay, liveDelay, risk, streetStop, timing, reliability, weights } from "../ranking";
import type { Planner } from "../usePlanner";

export function TripControls({ planner }: { planner: Planner }) {
  const p = planner.preferences;
  const change = planner.changePreferences;
  return (
    <fieldset className="journey">
      <legend>{tr("Trip preferences", "Preferencias de viaje")}</legend>
      <label>
        {tr("Sort by", "Ordenar por")}
        <select
          value={p.priority}
          onChange={(e) =>
            change({
              ...p,
              priority: e.target.value === "earliest" ? "earliest" : "reliable",
              night: e.target.value === "earliest" ? false : p.night,
            })
          }
        >
          <option value="reliable">{tr("Reliability first", "Fiabilidad")}</option>
          <option value="earliest">{tr("Earliest arrival", "Llegada más temprana")}</option>
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          checked={p.walk > 0}
          onChange={(e) => change({ ...p, walk: e.target.checked ? 15 : 0, night: false })}
        />
        {tr("Allow walking", "Permitir caminar")}
      </label>
      {p.walk > 0 && (
        <>
          <label>
            {tr("Total walk limit", "Máximo a pie")}
            <select value={p.walk} onChange={(e) => change({ ...p, walk: Number(e.target.value) })}>
              {[5, 10, 15, 20, 25, 30, 35].map((n) => (
                <option key={n} value={n}>
                  {n} min
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={p.night}
              onChange={(e) => change({ ...p, night: e.target.checked, priority: "reliable" })}
            />
            {tr(
              "Night · reliability, then less walking",
              "Noche · fiabilidad y luego menos caminata",
            )}
          </label>
          {p.night && (
            <small>
              {tr(
                "Check crossings and lighting before leaving. Street names identify stops only. Lighting is unverified.",
                "Revisa los cruces y la iluminación antes de salir. Los nombres de calles solo identifican paradas. Iluminación sin verificar.",
              )}
            </small>
          )}
        </>
      )}
      {p.walk === 0 && (
        <small>
          {tr(
            "Only stops at your exact endpoints and same-location transfers.",
            "Solo paradas en los puntos elegidos y conexiones en el mismo lugar.",
          )}
        </small>
      )}
    </fieldset>
  );
}

export function RideIcon({ leg }: { leg: RideLeg }) {
  const train = [0, 1, 2].includes(leg.route_type ?? 3);
  const mode =
    leg.route_type === 0
      ? "Metromover"
      : leg.route_type === 1
        ? "Metrorail"
        : leg.route_type === 2
          ? tr("Rail", "Tren")
          : tr("Bus", "Autobús");
  const label = routeLabel(leg.route);
  return (
    <span className="ride-icon" data-risk={risk(leg)} title={mode + " " + label}>
      <svg
        viewBox="0 0 24 24"
        width="21"
        height="21"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        aria-hidden
      >
        {train ? (
          <path d="M5 14V6Q5 2 12 2T19 6V14Q19 17 16 17H8Q5 17 5 14ZM5 10H19M12 4V10M8 13H10M14 13H16M9 17L4 23M15 17L20 23M7 20H17" />
        ) : (
          <path d="M5 18V5Q5 3 8 3H16Q19 3 19 5V18H5ZM5 6H19M5 13H19M8 15.5H10M14 15.5H16M7 18V21H9V18M15 18V21H17V18M2 7V11M22 7V11" />
        )}
      </svg>
      <span className="visually-hidden">{mode} </span>
      {label}
      <span className="visually-hidden"> {leg.record?.grade ?? tr("Ungraded", "Sin nota")}</span>
    </span>
  );
}

export function atTime(iso: string, leg: RideLeg) {
  return clockTime(new Date(Date.parse(iso) + delay(leg) * 1000).toISOString());
}

export function TripSummary({
  option,
  first,
  fastest,
}: {
  option: PlanOption;
  first: number;
  fastest: number;
}) {
  const { tier, score, leave, arrive, live } = timing(option);
  const diff = Math.round((first - arrive) / 60000);
  const labels = [
    tr("Reliable", "Fiable"),
    tr("Mixed / uncertain", "Mixta / sin datos"),
    tr("Lower reliability", "Menos fiable"),
  ];
  const rides = option.legs.filter((leg): leg is RideLeg => leg.type === "bus");
  return (
    <>
      <span className="trip-ranking">
        <strong className="tier" data-risk={tier}>
          {labels[tier]} · {score}/100
        </strong>
        {arrive === fastest && <strong>{tr("Earliest", "Primera llegada")}</strong>}
      </span>
      <span className="trip__times">
        <span>
          {clockTime(new Date(leave).toISOString())} → {clockTime(new Date(arrive).toISOString())}
        </span>
        <span className="trip__duration">
          {Math.max(1, Math.round((arrive - leave) / 60000))} min
        </span>
      </span>
      <span className="trip__chain">
        {option.legs.map((leg, i) =>
          leg.type === "walk" && !leg.duration_s ? null : (
            <span className="trip__link" key={i}>
              {leg.type === "walk" ? (
                <span className="trip__walk">🚶 {Math.ceil(leg.duration_s / 60)} min</span>
              ) : (
                <RideIcon leg={leg} />
              )}
            </span>
          ),
        )}
      </span>
      <span className="trip-meta">
        {live ? tr("Estimated", "Estimado") : tr("Scheduled", "Programado")} ·{" "}
        {Math.ceil(option.walk_s / 60)} min {tr("walking", "a pie")}
      </span>
      {diff > 0 && (
        <strong className="saving">
          {tr(
            `Arrives ${diff} min before the top pick`,
            `Llega ${diff} min antes de la primera opción`,
          )}
        </strong>
      )}
      {rides.map((r) =>
        liveDelay(r) != null && r.live.delay_s != null ? (
          <span key={r.trip_id} className="trip-meta">
            {routeLabel(r.route)} · {atTime(r.board.at, r)} · {delayText(r.live.delay_s)}
          </span>
        ) : null,
      )}
    </>
  );
}

export function WalkReview({
  from,
  to,
  night,
}: {
  from: LatLon;
  to: LatLon & { name?: string | null };
  night: boolean;
}) {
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
      <a className="walk-review" href={url} target="_blank" rel="noreferrer">
        {tr("Review walk in Google Maps", "Ver caminata en Google Maps")} ↗
      </a>
    </div>
  );
}

export function ScoreDetails({ option }: { option: PlanOption }) {
  const { score, factors, missing } = reliability(option.legs);
  const labels = {
    show: tr("Trips that ran", "Viajes realizados"),
    punctual: tr("On-time stops", "Puntualidad"),
    delay: tr("Live timing", "Horario en vivo"),
    transfer: tr("Making connections", "Conexiones"),
    gps: tr("GPS freshness", "Señal GPS"),
    slot: tr("Same day & time", "Mismo día y hora"),
  };
  const rides = option.legs.filter((r): r is RideLeg => r.type === "bus");
  return (
    <details className="score-detail">
      <summary>
        {tr("Reliability breakdown", "Detalle de fiabilidad")} · {score}/100
      </summary>
      <dl>
        {(Object.keys(weights) as (keyof typeof weights)[]).map((k) => (
          <div key={k}>
            <dt>
              {labels[k]} · {weights[k]}%
            </dt>
            <dd>
              {k === "transfer" && rides.length === 1
                ? tr("Direct", "Directo")
                : Math.round(factors[k]) + "/100"}
              {missing.has(k) ? " *" : ""}
            </dd>
          </div>
        ))}
      </dl>
      {missing.size > 0 && (
        <p>
          {tr(
            "* Missing observations count as 50/100 for that ride or connection.",
            "* Los datos que faltan cuentan como 50/100 para ese tramo o conexión.",
          )}
        </p>
      )}
      <p>
        {tr(
          "Each factor uses the weakest ride. Connections use historical delays, walking time and two minutes to change. Direct trips get all 15 points.",
          "Cada factor usa el peor tramo. Las conexiones consideran retrasos anteriores, caminata y dos minutos para cambiar. Los viajes directos reciben 15 puntos.",
        )}
      </p>
      {rides.map((r) => (
        <p key={r.trip_id}>
          <b>{routeLabel(r.route)}</b> · {r.record?.judged ?? 0} {tr("trips", "viajes")} ·{" "}
          {r.board.delays_s?.length ?? 0} {tr("comparable arrivals", "llegadas similares")}
          {r.live.gps_age_s != null && " · GPS " + r.live.gps_age_s + " s"}
        </p>
      ))}
    </details>
  );
}
