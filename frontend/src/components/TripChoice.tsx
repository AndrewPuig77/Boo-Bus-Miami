import {
  clockTime,
  delayText,
  capital,
  rideName,
  routeName,
  tidyName,
  type LatLon,
  type PlanOption,
  type RideLeg,
} from "../api";
import { tr } from "../language";
import {
  arrivalDelay,
  delay,
  liveDelay,
  transfers,
  walkMinutes,
  type Lost,
  type Priority,
  share,
  streetStop,
  timing,
  reliability,
  tripReasons,
  weights,
  type Pace,
} from "../ranking";
import type { Planner } from "../usePlanner";
import { feetOrMiles, noPath, useWalks, walkKey } from "../walks";
import { ModeIcon, isTrain } from "./ModeIcon";

export function AccessChoices({ planner }: { planner: Planner }) {
  const p = planner.preferences;
  return (
    <fieldset className="journey access-choices">
      <legend>{tr("Transit & accessibility", "Transporte y accesibilidad")}</legend>
      {(["bus", "metro"] as const).map((mode) => (
        <label key={mode}>
          <input
            type="checkbox"
            checked={p.transit === mode}
            onChange={(e) =>
              planner.changePreferences({ ...p, transit: e.target.checked ? mode : "all" })
            }
          />
          {mode === "bus"
            ? tr("Buses only", "Solo autobuses")
            : tr("Metrorail only", "Solo Metrorail")}
        </label>
      ))}
      <label>
        <input
          type="checkbox"
          checked={p.accessible}
          onChange={(e) => planner.changePreferences({ ...p, accessible: e.target.checked })}
        />
        {tr("Wheelchair access", "Acceso en silla de ruedas")}
      </label>
      {p.accessible && (
        <small>
          {tr(
            "Only vehicles and stops marked accessible. Walking paths and elevator service are unverified.",
            "Solo vehículos y paradas marcados como accesibles. No se verifican los caminos ni el servicio de ascensores.",
          )}
        </small>
      )}
    </fieldset>
  );
}

export function TripControls({ planner }: { planner: Planner }) {
  const p = planner.preferences;
  const change = planner.changePreferences;
  return (
    <fieldset className="journey">
      <legend>{tr("Trip preferences", "Preferencias de viaje")}</legend>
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
              {[5, 10, 15, 20, 25, 30, 35, 45, 60].map((n) => (
                <option key={n} value={n}>
                  {n} min
                </option>
              ))}
            </select>
          </label>
          <label>
            {tr("Walking speed", "Velocidad al caminar")}
            <select value={p.pace} onChange={(e) => change({ ...p, pace: e.target.value as Pace })}>
              <option value="slow">{tr("Slow", "Lenta")}</option>
              <option value="normal">{tr("Normal", "Normal")}</option>
              <option value="fast">{tr("Fast", "Rápida")}</option>
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={p.night}
              onChange={(e) => change({ ...p, night: e.target.checked, priority: "reliable" })}
            />
            {tr("Traveling at night", "Viajo de noche")}
          </label>
          <small>
            {tr(
              "Shows the most reliable trips first, then the ones with less walking.",
              "Muestra primero los viajes más confiables y luego los que piden caminar menos.",
            )}
          </small>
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
      <label>
        <input
          type="checkbox"
          checked={p.roomy}
          onChange={(e) => change({ ...p, roomy: e.target.checked })}
        />
        {tr("More time to change buses", "Más tiempo para cambiar de autobús")}
      </label>
      <small>
        {tr(
          "Skips rushed connections. Trips may take longer.",
          "Evita las conexiones apuradas. El viaje puede tardar más.",
        )}
      </small>
    </fieldset>
  );
}

/** The ride's number, edged in its route's color like its label and line on the map. */
export function RideIcon({ leg }: { leg: Pick<RideLeg, "route" | "route_type"> }) {
  const train = isTrain(leg.route_type);
  const mode =
    leg.route_type === 0
      ? "Metromover"
      : leg.route_type === 1 || leg.route_type === 2
        ? "Metrorail"
        : tr("Bus", "Autobús");
  const label = routeName(leg.route);
  return (
    <span
      className={`ride-icon ${train ? "ride-icon--train" : ""}`}
      style={{ borderColor: `#${leg.route.color ?? "334155"}` }}
      title={mode + " " + label}
    >
      <ModeIcon train={train} />
      <span className="visually-hidden">{mode} </span>
      {label}
    </span>
  );
}

export function atTime(iso: string, leg: RideLeg) {
  return clockTime(
    new Date(
      Date.parse(iso) + (iso === leg.alight.at ? arrivalDelay(leg) : delay(leg)) * 1000,
    ).toISOString(),
  );
}

function rideStatus(leg: RideLeg): string {
  if (leg.on_board) {
    const late = liveDelay(leg);
    return tr("You're on it", "Vas a bordo") + (late == null ? "" : " · " + delayText(late));
  }
  if (leg.live.ghost_reason === "stopped") return tr("Not moving", "No se mueve");
  if (leg.live.ghost_reason === "late") return tr("Very late", "Muy tarde");
  if (leg.live.ghost_reason) return tr("Has a problem", "Tiene un problema");
  if (leg.live.not_moving) return tr("Not moving", "No se mueve");
  if (leg.live.possible_no_show) return tr("May not come", "Podría no pasar");
  const seconds = liveDelay(leg);
  if (seconds != null) {
    const label =
      (leg.live.gps_age_s ?? 300) <= 90
        ? tr("Live · ", "En vivo · ")
        : tr("Last report · ", "Último reporte · ");
    return label + delayText(seconds);
  }
  if (leg.live.status === "tracking" && (leg.live.gps_age_s ?? 300) <= 90)
    return tr("No delay estimate", "Sin estimación de retraso");
  if (leg.live.status === "not_tracking") return tr("Not yet detected", "Aún sin detectar");
  if (leg.live.status === "tracking" && (leg.live.gps_age_s ?? 0) >= 300)
    return tr("Old GPS signal", "Señal GPS antigua");
  if ((leg.live.route_running_late_s ?? 0) > 300)
    return tr("Route running late", "Ruta con retraso");
  return tr("Scheduled only", "Solo horario");
}

const reasonLabels = {
  crash: [1, tr("Crash nearby", "Choque cercano")],
  blockage: [1, tr("Roadblock nearby", "Bloqueo cercano")],
  congestion: [1, tr("Traffic reported nearby", "Tráfico cercano")],
  traffic: [1, tr("Other buses slowing down", "Otros buses van más lento")],
  missed: [2, tr("Often doesn't come", "A menudo no pasa")],
  longWait: [2, tr("Long wait if missed", "Larga espera si lo pierdes")],
  soon: [0, tr("Another ride soon", "Otra salida pronto")],
  transferRisk: [2, tr("May miss connection", "Podrías perder la conexión")],
  tight: [1, tr("Tight connection", "Poco tiempo para cambiar")],
  early: [2, tr("Often arrives early here", "Suele llegar antes aquí")],
  late: [2, tr("Often late at this hour", "Suele retrasarse a esta hora")],
  irregular: [1, tr("Often off schedule", "Suele ir fuera de horario")],
  limited: [1, tr("Limited history", "Pocos datos históricos")],
  unknownTransfer: [1, tr("Transfer uncertain", "Conexión incierta")],
  gps: [1, tr("No recent GPS", "Sin GPS reciente")],
  bus: [0, tr("Bus tracked", "Autobús localizado")],
  train: [0, tr("Train tracked", "Tren localizado")],
  tracked: [0, tr("Live tracking", "Seguimiento en vivo")],
  direct: [0, tr("No transfers", "Sin transbordos")],
  easyTransfer: [0, tr("Time to transfer", "Tiempo para cambiar")],
} as const;

const incidentNotes = {
  crash: tr(
    "Still your best choice, even with a crash nearby.",
    "Sigue siendo tu mejor opción, aun con un choque cercano.",
  ),
  blockage: tr(
    "Still your best choice, even with a road blocked nearby.",
    "Sigue siendo tu mejor opción, aun con una calle bloqueada cerca.",
  ),
  congestion: tr(
    "Still your best choice, even with traffic nearby.",
    "Sigue siendo tu mejor opción, aun con tráfico cerca.",
  ),
};

export function TripSummary({
  option,
  best,
  lost,
  first,
  view = "row",
}: {
  option: PlanOption;
  /** Set when this trip no longer works but is still on screen. */
  lost?: Lost;
  /** What this trip is first for, when the rider asked for less walking or fewer transfers. */
  first?: Priority;
  /** row: a tappable list entry. best, faster: under a heading that already says what it is. */
  view?: "row" | "open" | "best" | "faster";
  best: { option: PlanOption; tier: number; arrive: number; score: number };
}) {
  const { tier, leave, arrive, score } = timing(option);
  const rides = option.legs.filter((leg): leg is RideLeg => leg.type === "bus");
  const sooner = Math.floor(arrive / 60000) < Math.floor(best.arrive / 60000);
  const recommended = !lost && option === best.option && tier === 0;
  const reasons = tripReasons(option.legs);
  const incident = rides.find((leg) => leg.forecast?.incident)?.forecast?.incident;
  // Say why a trip with a problem nearby is still the one to take, in place of the bare tag.
  const note = recommended && incident ? incidentNotes[incident] : null;
  // The faster trip's note already says what could go wrong.
  const tags =
    view === "faster"
      ? reasons.filter(
          (reason) => !["missed", "longWait", "transferRisk", "tight"].includes(reason),
        )
      : note
        ? reasons.filter((reason) => reason !== incident)
        : reasons;
  const historicalRisk = reasons.some((reason) =>
    ["missed", "late", "irregular", "early"].includes(reason),
  );
  const pick =
    first === "walk"
      ? tr("Least walking", "Menos caminata")
      : first === "transfers"
        ? transfers(option)
          ? tr("Fewest transfers", "Menos transbordos")
          : tr("No transfers", "Sin transbordos")
        : null;
  if (lost) {
    return (
      <>
        <span className="trip-verdict" data-risk={2}>
          <strong>
            {lost === "problem"
              ? tr("This trip has a problem", "Este viaje tiene un problema")
              : tr("No longer available", "Ya no está disponible")}
          </strong>
          {view === "row" && <span className="trip-chevron" aria-hidden />}
        </span>
        {rides.map((leg) => (
          <span className="ride-status" key={leg.trip_id}>
            <RideIcon leg={leg} />
            {lost === "problem" && (
              <strong data-warning={!!leg.live.ghost_reason || leg.live.possible_no_show === true}>
                {rideStatus(leg)}
              </strong>
            )}
          </span>
        ))}
      </>
    );
  }
  const headline = recommended
    ? tr("Recommended", "Recomendado")
    : sooner && tier === 1 && historicalRisk
      ? tr(
          "May arrive sooner, but has a mixed record",
          "Puede llegar antes, con un historial irregular",
        )
      : sooner && tier === 2 && historicalRisk
        ? tr(
            "May arrive sooner, but historically less reliable",
            "Puede llegar antes, pero su historial es menos fiable",
          )
        : sooner && tier === 2
          ? tr("May arrive sooner, but less reliable", "Puede llegar antes, pero es menos fiable")
          : sooner && tier === 1
            ? tr("May arrive sooner, but less certain", "Puede llegar antes, con más incertidumbre")
            : sooner && score < best.score
              ? tr("Sooner, slightly less reliable", "Antes, con algo menos de fiabilidad")
              : tier === 0
                ? tr("Reliable option", "Opción fiable")
                : tier === 1
                  ? tr("Timing less certain", "Horario menos seguro")
                  : tr("Less reliable", "Menos fiable");
  return (
    <>
      {view !== "faster" && !(view === "best" && recommended) && (
        <span className="trip-verdict" data-risk={tier}>
          <strong>{headline}</strong>
          {view === "row" && <span className="trip-chevron" aria-hidden />}
        </span>
      )}
      {pick && (
        <strong className="trip-note">
          ✓ {pick}
          {first === "walk" && ` · ${walkMinutes(option)} min`}
        </strong>
      )}
      {note && <span className="trip-note">{note}</span>}
      <span className="trip-reasons">
        {tier > 0 && tags.some((t) => reasonLabels[t][0] > 0) && <b>{tr("Why:", "Motivo:")}</b>}
        {tags.map((reason) => {
          const [riskLevel, label] = reasonLabels[reason];
          return (
            <span key={reason} data-risk={riskLevel}>
              {label}
            </span>
          );
        })}
      </span>
      <span className="trip-clock">
        <span>
          {rides[0]?.on_board ? (
            <>
              {tr("Get off", "Bajar")} <b>{atTime(rides[0].alight.at, rides[0])}</b>
            </>
          ) : (
            <>
              {tr("Leave", "Salida")} <b>{clockTime(new Date(leave).toISOString())}</b>
            </>
          )}
        </span>
        <span>
          {rides.at(-1)?.forecast?.adjustment_s
            ? tr("Arrive about", "Llegada aprox.")
            : tr("Arrive", "Llegada")}{" "}
          <b>{clockTime(new Date(arrive).toISOString())}</b>
        </span>
      </span>
      {rides[0]?.on_board && (
        <span className="get-off">
          {tr("Get off at", "Baja en")}{" "}
          <b>{rides[0].alight.name ? tidyName(rides[0].alight.name) : rides[0].alight.stop_id}</b>
        </span>
      )}
      {rides.map((leg, i) => (
        <span className="ride-status" key={leg.trip_id}>
          {i > 0 && <span className="visually-hidden">{tr("Transfer to", "Cambia a")} </span>}
          <RideIcon leg={leg} />
          <strong
            data-warning={Math.abs(liveDelay(leg) ?? 0) >= 30 || leg.live.status === "not_tracking"}
          >
            {rideStatus(leg)}
          </strong>
        </span>
      ))}
      <span className="walk-total">
        {option.walk_s === 0
          ? tr("No walking", "Sin caminar")
          : Math.ceil(option.walk_s / 60) + tr(" min walk", " min a pie")}
      </span>
    </>
  );
}

/** What could go wrong with a quicker trip, and when you'd arrive if it did. */
export function FasterNote({ option }: { option: PlanOption }) {
  const { weak, arrive } = timing(option);
  const name =
    weak &&
    capital(
      (weak.ride.route_type === 3 ? tr("", "el ") : "") +
        rideName(weak.ride.route, weak.ride.route_type),
    );
  if (!weak || weak.missed < 5)
    return (
      <p className="faster-note">
        {tr("Its times are less certain.", "Su horario es menos seguro.")}
      </p>
    );
  const [some, all] = share(weak.missed);
  const backup = clockTime(new Date(arrive + weak.gap * 1000).toISOString());
  return (
    <p className="faster-note">
      <strong>
        {weak.kind === "noShow"
          ? tr(
              `${name} doesn't show up about ${some} in ${all} times.`,
              `${name} no pasa cerca de ${some} de cada ${all} veces.`,
            )
          : tr(
              `You could miss the change to ${name} about ${some} in ${all} times.`,
              `Podrías perder la conexión (${routeName(weak.ride.route)}) cerca de ${some} de cada ${all} veces.`,
            )}
      </strong>{" "}
      {weak.kind === "noShow"
        ? tr("If it doesn't come, you'd arrive about ", "Si no pasa, llegarías sobre las ")
        : tr("If you do, you'd arrive about ", "Si la pierdes, llegarías sobre las ")}
      <b>{backup}</b>
      {backup.endsWith(".") ? "" : "."}
    </p>
  );
}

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

export function ScoreDetails({ option }: { option: PlanOption }) {
  const { score, factors, missing } = reliability(option.legs);
  const labels = {
    show: tr("Tracked now or past service", "GPS actual o servicio anterior"),
    punctual: tr("On-time stops", "Puntualidad"),
    delay: tr("Live timing", "Horario en vivo"),
    transfer: tr("Making connections", "Conexiones"),
    gps: tr("GPS freshness", "Señal GPS"),
    slot: tr("Same day & time", "Mismo día y hora"),
  };
  const rides = option.legs.filter((r): r is RideLeg => r.type === "bus");
  return (
    <details className="score-detail">
      <summary>{tr("How reliable is this trip?", "¿Qué tan fiable es este viaje?")}</summary>
      <p>
        {tr("Score", "Nota")}: {score}/100
      </p>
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
          "Within each color, we compare arrival times including estimated time lost to missed trips, transfers and delays when backup data is available. Fresh GPS replaces past show-up rates for that ride. Route history covers 30 days. Each factor uses the weakest ride. Connections use historical delays, walking time and two minutes to change. Direct trips get all 15 points.",
          "Dentro de cada color, si hay datos de otras salidas, comparamos llegadas considerando posibles esperas por viajes perdidos, conexiones y retrasos. El GPS reciente sustituye la tasa histórica de servicio. El historial de la ruta cubre 30 días. Cada factor usa el peor tramo. Las conexiones consideran retrasos anteriores, caminata y dos minutos para cambiar. Los viajes directos reciben 15 puntos.",
        )}
      </p>
      {rides.map((r) => (
        <p key={r.trip_id}>
          <b>{routeName(r.route)}</b> · {r.record?.judged ?? 0} {tr("trips", "viajes")} ·{" "}
          {r.board.delays_s?.length ?? 0} {tr("comparable arrivals", "llegadas similares")}
          {r.forecast && (
            <>
              {r.forecast.segments > 0 && (
                <>
                  <br />
                  {tr("GPS history used for ", "Historial GPS de ")}
                  {r.forecast.segments}
                  {tr(" stop-to-stop segments", " tramos entre paradas")}
                </>
              )}
              {r.forecast.traffic_s > 0 && (
                <>
                  <br />
                  {tr("Nearby buses indicate slower travel.", "Otros autobuses indican demoras.")}
                </>
              )}
              {r.forecast.incident && (
                <>
                  <br />
                  {reasonLabels[r.forecast.incident][1]} ·{" "}
                  <a
                    href="https://trafficincidents.flhsmv.gov/SmartWebClient/CadView.aspx"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Florida Highway Patrol
                  </a>
                </>
              )}
            </>
          )}
          {r.next_departure_gap_s != null && (
            <>
              <br />
              {tr(
                "Next scheduled departure after this one in ",
                "Siguiente salida programada después de esta en ",
              )}
              {Math.ceil(r.next_departure_gap_s / 60)} min
            </>
          )}
          {r.live.gps_age_s != null && " · GPS " + r.live.gps_age_s + " s"}
        </p>
      ))}
    </details>
  );
}
