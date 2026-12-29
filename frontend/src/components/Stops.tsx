import { useEffect, useState } from "react";

import { fetchStops, type Stop } from "../api";
import { stopName } from "../format";
import { tr } from "../language";
import { minutesAway, type Pace } from "../ranking";
import type { LocationState } from "./NearMe";
import { useStops, type Station } from "./SaveStop";
import { StopDepartures } from "./StopLayer";

function StationList({
  stops,
  nearest = false,
  pace = "normal",
}: {
  stops: Station[];
  nearest?: boolean;
  pace?: Pace;
}) {
  const [choice, choose] = useState<string | null>(null);
  const current = choice ?? (nearest ? stops[0]?.stop_id : undefined);
  return (
    <>
      {stops.map((s) => {
        const open = current === s.stop_id;
        return (
          <div key={s.stop_id}>
            <button
              className="saved-row"
              aria-expanded={open}
              onClick={() => choose(open ? "" : s.stop_id)}
            >
              <strong>{stopName(s)}</strong>
              {"distance_m" in s && (
                <small>
                  {minutesAway(Number(s.distance_m), pace)} {tr("min walk", "min a pie")}
                </small>
              )}
              <span aria-hidden>{open ? "−" : "+"}</span>
            </button>
            {open && <StopDepartures stop={s} />}
          </div>
        );
      })}
    </>
  );
}

export function SavedStops() {
  const saved = useStops();
  return (
    <>
      <h2>{tr("Saved stops", "Paradas guardadas")}</h2>
      {saved.length ? (
        <StationList stops={saved} />
      ) : (
        <p>
          {tr("Open a stop, then tap “Save stop”.", "Abre una parada y toca «Guardar parada».")}
        </p>
      )}
    </>
  );
}

/** How finding the nearest stops is going, when there are none to show. */
function searching(location: LocationState): string {
  if (location.kind === "error") return location.message;
  if (location.kind === "locating") return tr("Finding you…", "Buscando tu ubicación…");
  if (location.kind === "found" && !location.stops.length)
    return tr("No bus stops within a 10-minute walk.", "No hay paradas a 10 minutos a pie.");
  return "";
}

export function Stops({
  location,
  locate,
  routeId,
  pace,
}: {
  location: LocationState;
  locate: () => void;
  routeId: string;
  pace: Pace;
}) {
  const [stops, setStops] = useState<Stop[]>([]);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  useEffect(() => {
    setStops([]);
    setFailed(false);
    if (!routeId) return;
    const controller = new AbortController();
    fetchStops(routeId, controller.signal)
      .then(setStops)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [routeId]);
  return (
    <>
      <button className="trip__map" onClick={locate}>
        {tr("Find nearby stops", "Buscar paradas cercanas")}
      </button>
      <p role="status">{searching(location)}</p>
      <StationList stops={location.kind === "found" ? location.stops : []} nearest pace={pace} />
      {routeId ? (
        <>
          <h2>{tr("Route stops", "Paradas de la ruta")}</h2>
          <input
            className="place__input"
            type="search"
            aria-label={tr("Search stops", "Buscar paradas")}
            placeholder={tr("Search stops", "Buscar paradas")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {failed && (
            <p role="alert">
              {tr("Could not load route stops.", "No se pudieron cargar las paradas de la ruta.")}
            </p>
          )}
          <StationList
            stops={stops.filter((s) =>
              (s.name + " " + s.stop_id).toLowerCase().includes(query.toLowerCase()),
            )}
          />
        </>
      ) : (
        <p>
          {tr(
            "Choose a route on the map to browse its stops.",
            "Elige una ruta en el mapa para ver sus paradas.",
          )}
        </p>
      )}
    </>
  );
}
