import type { ReactNode } from "react";

import type { PlanNote } from "../api";
import { clockTime, minutes } from "../format";
import { tr } from "../language";
import type { Planner } from "../usePlanner";
import { ParkedBus, RollingBus } from "./BusArt";

const NOTES: Record<PlanNote, string> = {
  walk: "",
  no_stops_near_start: tr(
    "There are no bus stops within a 12-minute walk of where you're starting.",
    "No hay paradas a 12 minutos a pie de tu origen.",
  ),
  no_stops_near_end: tr(
    "There are no bus stops within a 12-minute walk of where you're going.",
    "No hay paradas a 12 minutos a pie de tu destino.",
  ),
  no_buses: tr(
    "No buses can get you there in the next 90 minutes. Try again later.",
    "No hay conexión en los próximos 90 minutos. Inténtalo más tarde.",
  ),
  bus_gone: tr(
    "We can't see your bus right now. It may have finished its trip. Tap Change to choose again.",
    "No vemos tu autobús ahora. Quizá terminó su viaje. Toca Cambiar para elegir de nuevo.",
  ),
  no_schedule: tr("There's no bus schedule for today.", "No hay horario para hoy."),
};

/** While a search runs, and when it finds nothing or only a saved trip. */
export function SearchStatus({
  planner,
  filtered,
  clear,
}: {
  planner: Planner;
  /** The rider's filters could be why nothing was found. */
  filtered: boolean;
  /** The button that clears them. */
  clear: ReactNode;
}) {
  const { state, refresh } = planner;
  return (
    <>
      {state.status === "locating" && (
        <p className="planner__status">{tr("Finding your location…", "Buscando tu ubicación…")}</p>
      )}
      {state.status === "loading" && (
        <div className="planner__status finding">
          <p>{tr("Finding trips…", "Buscando viajes…")}</p>
          <RollingBus />
        </div>
      )}
      {state.status === "error" && (
        <p className="planner__status planner__status--error" role="alert">
          {state.message}{" "}
          <button type="button" className="link-button" onClick={refresh}>
            {tr("Try again", "Reintentar")}
          </button>
        </p>
      )}
      {state.status === "done" && state.savedAt !== undefined && (
        <p className="planner__status planner__status--error" role="status">
          {tr("No connection. This is the trip saved at", "Sin conexión. Viaje guardado a las")}{" "}
          {clockTime(state.savedAt)}
          {tr(", without live bus info.", ", sin datos en vivo.")}{" "}
          <button type="button" className="link-button" onClick={refresh}>
            {tr("Try again", "Reintentar")}
          </button>
        </p>
      )}
      {state.status === "done" &&
        !state.plan.possibleNoShows?.length &&
        !state.plan.options.length &&
        filtered && (
          <div role="status" className="planner__status no-match">
            <p>
              {planner.preferences.accessible
                ? tr(
                    "No matching trips with confirmed wheelchair access. Some stops or vehicles may lack access information.",
                    "No hay viajes con acceso confirmado para silla de ruedas. Pueden faltar datos de paradas o vehículos.",
                  )
                : tr(
                    "No trips match your filters. Clear them to see every trip.",
                    "No hay viajes con tus filtros. Quítalos para ver todos los viajes.",
                  )}
            </p>
            {clear}
          </div>
        )}
      {state.status === "done" &&
        !filtered &&
        !state.plan.possibleNoShows?.length &&
        !state.plan.options.length &&
        (!state.plan.note || state.plan.note === "no_buses") && (
          <section role="status" className="card no-trips">
            <ParkedBus />
            <h3>{tr("No trips right now", "No hay viajes ahora")}</h3>
            <p>
              {state.plan.bus
                ? state.plan.bus.get_off != null
                  ? tr(
                      "No trip works from that stop. Try “Best stop for this trip”.",
                      "No hay viaje desde esa parada. Prueba “La mejor parada”.",
                    )
                  : tr(
                      "No trip found from the stops your bus has left.",
                      "No hay viaje desde las paradas que le quedan a tu autobús.",
                    )
                : tr(
                    "No trips leave in the next 90 minutes from stops a short walk away.",
                    "No hay viajes en los próximos 90 minutos desde paradas cercanas.",
                  )}
            </p>
            <button type="button" className="big-button" onClick={refresh}>
              {tr("Check again", "Volver a comprobar")}
            </button>
          </section>
        )}
      {state.status === "done" && state.plan.note === "walk" && (
        <p className="planner__status">
          {tr("It's only about", "Son unos")} {minutes(state.plan.walk_only_s)}{" "}
          {tr(
            "on foot, so walking is quicker than waiting for a bus.",
            "a pie. Caminando llegas antes.",
          )}
        </p>
      )}
      {state.status === "done" &&
        !filtered &&
        state.plan.note &&
        state.plan.note !== "walk" &&
        state.plan.note !== "no_buses" && (
          <p className="planner__status">{NOTES[state.plan.note]}</p>
        )}
    </>
  );
}
