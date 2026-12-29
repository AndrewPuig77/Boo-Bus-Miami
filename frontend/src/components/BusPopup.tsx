import type { GhostReason, Route, TripDetail, Vehicle } from "../api";
import type { DotShape } from "../dots";
import { capital, clockTime, delayText, destination, routeName, tidyName } from "../format";
import { tr } from "../language";
import { compass } from "../lateness";
import { Age } from "./Age";
import { ghostAdvice, GhostTag, notMovingAdvice } from "./GhostTag";
import { GradeBadge } from "./GradeBadge";
import { isTrain } from "./ModeIcon";
import { RouteBadge } from "./RouteBadge";

const MPS_TO_MPH = 2.23694;

/** Where the bus stops next, and when. */
function NextStop({ detail: { latest, next_stop: next } }: { detail: TripDetail }) {
  if (!next) return null;
  // A rough estimate: assumes the bus stays as late as it is now.
  const late = latest && Math.abs(latest.delay_s) >= 60 ? latest.delay_s : 0;
  return (
    <div>
      {tr("Next stop:", "Próxima parada:")}{" "}
      <strong>{next.stop_name ? tidyName(next.stop_name) : next.stop_id}</strong>,{" "}
      {late ? tr("about", "aprox.") : tr("scheduled", "previsto")}{" "}
      {clockTime(Date.parse(next.scheduled_at) + late * 1000)}
    </div>
  );
}

function TripStats({
  detail,
  onSelectRoute,
}: {
  detail: TripDetail;
  onSelectRoute: (routeId: string) => void;
}) {
  const { latest, progress, history, route } = detail;
  return (
    <>
      <div className="bus-popup__row">
        {latest ? (
          <span>
            {capital(delayText(latest.delay_s))} {tr("at", "en")}{" "}
            {latest.stop_name ? tidyName(latest.stop_name) : latest.stop_id}, {clockTime(latest.at)}
          </span>
        ) : (
          tr("Hasn't reached its first stop yet", "Aún no llega a la primera parada")
        )}
      </div>
      <div className="bus-popup__row">
        {tr("Passed", "Pasó por")} {progress.stops_passed} {tr("of", "de")} {progress.stops_total}{" "}
        {tr("stops", "paradas")}
      </div>

      {history.judged > 0 && (
        <div className="bus-popup__row">
          {tr("This trip, last", "Este viaje, últimos")} {history.days}{" "}
          {tr("days: showed up", "días: llegó")} {history.showed_up} {tr("of", "de")}{" "}
          {history.judged}
          {history.typical_delay_s !== null && (
            <>
              {tr(", usually", ", normalmente")} {delayText(history.typical_delay_s)}
            </>
          )}
        </div>
      )}
      <div className="bus-popup__row">
        <GradeBadge grade={route.grade} />
        <span>
          {tr("Route", "Ruta")} {routeName(route)}
          {route.on_time_pct !== null && (
            <>
              {" "}
              · {Math.round(route.on_time_pct)}
              {tr("% of stops on time", "% de paradas a tiempo")}
            </>
          )}
        </span>
      </div>
      <button type="button" className="link-button" onClick={() => onSelectRoute(route.route_id)}>
        {tr("Open route report card", "Ver informe de la ruta")}
      </button>
    </>
  );
}

/** Which way the bus is going, and how fast. */
function Heading({ degrees, speed }: { degrees: number; speed: number | null }) {
  return (
    <div className="bus-popup__row">
      <span className="heading-arrow" style={{ transform: `rotate(${degrees}deg)` }} aria-hidden>
        ↑
      </span>
      {tr("Heading", "Dirección")} {compass(degrees)}
      {speed !== null && speed > 0.5 && (
        <>
          {" "}
          {tr("at", "en")} {Math.round(speed * MPS_TO_MPH)} mph
        </>
      )}
    </div>
  );
}

/** What a rider wants to know about one bus on the map. */
export function BusPopup({
  bus,
  route,
  dot,
  delayS,
  problem,
  stuck,
  heading,
  trip,
  loading,
  clockOffsetMs,
  onSelectRoute,
  onBoard,
  onResize,
}: {
  bus: Vehicle;
  route?: Route;
  /** How it's marked on the map. */
  dot: { color: string; shape?: DotShape };
  delayS?: number;
  /** Why it may not be worth waiting for. */
  problem: GhostReason | null;
  /** It hasn't moved for a while. */
  stuck: boolean;
  /** In degrees from north. */
  heading?: number;
  /** Its trip in full, once loaded. */
  trip: TripDetail | null;
  /** Set while the trip is still missing. */
  loading?: "loading" | "failed";
  clockOffsetMs: number;
  onSelectRoute: (routeId: string) => void;
  onBoard: (toward: string) => void;
  /** Its size changed, so it may need moving back into view. */
  onResize: () => void;
}) {
  const inService = bus.trip_id !== null;
  const train = isTrain(route?.route_type);
  const toward = trip?.headsign ? destination(trip.headsign) : "";
  return (
    <div className="bus-popup">
      {problem && (
        <strong className={`ghost-notice ${problem === "late" ? "ghost-notice--late" : ""}`}>
          <GhostTag reason={problem} /> {ghostAdvice(problem)}
        </strong>
      )}
      {!problem && stuck && (
        <strong className="ghost-notice ghost-notice--stuck">{notMovingAdvice()}</strong>
      )}
      <div className="bus-popup__title">
        {route ? (
          <>
            <RouteBadge route={route} />
            {toward ? tr("to ", "hacia ") + toward : route.long_name && tidyName(route.long_name)}
          </>
        ) : (
          tr("Not in service", "Fuera de servicio")
        )}
      </div>
      {!problem && inService && delayS !== undefined && (
        <div className="bus-popup__row bus-popup__delay">
          <span className="dot" data-shape={dot.shape} style={{ background: dot.color }} />
          {capital(delayText(delayS))}
        </div>
      )}
      {!problem && trip && <NextStop detail={trip} />}
      <div className="bus-popup__muted">
        {tr("Position updated", "Ubicación actualizada")}{" "}
        <Age since={Date.parse(bus.gps_ts)} clockOffsetMs={clockOffsetMs} />
      </div>
      {inService && (
        <button type="button" className="big-button" onClick={() => onBoard(toward)}>
          {train
            ? tr("I'm on this train", "Voy en este tren")
            : tr("I'm on this bus", "Voy en este autobús")}
        </button>
      )}
      <details className="bus-popup__more" onToggle={onResize}>
        <summary>{tr("More details", "Más detalles")}</summary>
        {route?.long_name && (
          <div className="bus-popup__row">
            {tr("Route", "Ruta")} {routeName(route)} · {tidyName(route.long_name)}
          </div>
        )}
        {heading !== undefined && <Heading degrees={heading} speed={bus.speed} />}
        {!problem && trip && <TripStats detail={trip} onSelectRoute={onSelectRoute} />}
        {!problem && loading && (
          <div className="bus-popup__row bus-popup__muted">
            {loading === "failed"
              ? tr("Couldn't load this trip's details.", "No se pudieron cargar los detalles.")
              : tr("Loading trip details…", "Cargando detalles…")}
          </div>
        )}
        <div className="bus-popup__muted">
          {train ? tr("Train", "Tren") : tr("Bus", "Autobús")} {bus.vehicle_id}
          {bus.trip_id && (
            <>
              {" "}
              {tr("· trip", "· viaje")} {bus.trip_id}
            </>
          )}
        </div>
      </details>
    </div>
  );
}
