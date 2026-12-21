import { tr } from "../language";
import { useEffect, useState } from "react";
import { fetchStops, tidyName, type Stop, type NearbyStop } from "../api";
import { load, save } from "../storage";
import { endpointName, type Endpoint, type Planner } from "../usePlanner";
import { StopDepartures } from "./StopLayer";

import { useStops, type Station } from "./SaveStop";

function StationList({ stops, nearest = false }: { stops: Station[]; nearest?: boolean }) {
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
              <strong>{s.name ? tidyName(s.name) : s.stop_id}</strong>
              {"distance_m" in s && (
                <small>{Math.max(1, Math.round(Number(s.distance_m) / 80))} min</small>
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
      <h3>{tr("Saved stops", "Paradas guardadas")}</h3>
      {saved.length ? (
        <StationList stops={saved} />
      ) : (
        <p>
          {tr(
            "Tap a stop to save its departures here.",
            "Toca una parada para guardar sus salidas aquí.",
          )}
        </p>
      )}
    </>
  );
}

export function Stops({
  nearby,
  locate,
  message,
  routeId,
}: {
  nearby: NearbyStop[];
  locate: () => void;
  message: string;
  routeId: string;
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
      <p role="status">{message}</p>
      <StationList stops={nearby} nearest />
      {routeId ? (
        <>
          <h3>{tr("Route stops", "Paradas de la ruta")}</h3>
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

type Places = Partial<Record<"Home" | "Work", Endpoint>>;
export function Shortcuts({ planner }: { planner: Planner }) {
  const [places, setPlaces] = useState(() => load<Places>("shortcuts", {}));
  return (
    <div className="shortcuts">
      {(["Home", "Work"] as const).map((label) => {
        const place = places[label];
        const name = label === "Home" ? tr("Home", "Casa") : tr("Work", "Trabajo");
        return (
          <div key={label}>
            {place && (
              <button className="saved-row" onClick={() => planner.setTo(place)}>
                <strong>{name}</strong> {endpointName(place)}
              </button>
            )}
            {(place || planner.to) && (
              <button
                className="link-button"
                onClick={() => {
                  const next = { ...places };
                  if (place) delete next[label];
                  else if (planner.to) next[label] = planner.to;
                  save("shortcuts", next);
                  setPlaces(next);
                }}
              >
                {place ? tr("Remove", "Eliminar") : tr("Save as", "Guardar como")} {name}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
