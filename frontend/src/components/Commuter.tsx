import { tr } from "../language";
import { useEffect, useState } from "react";
import { fetchStops, type NearbyStop, type Stop } from "../api";
import { tidyName } from "../format";
import { minutesAway, type Pace } from "../ranking";
import { load, save } from "../storage";
import { endpointName, type Endpoint, type Planner } from "../usePlanner";
import { PlaceField } from "./PlaceField";
import { StopDepartures } from "./StopLayer";

import { useStops, type Station } from "./SaveStop";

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
              <strong>{s.name ? tidyName(s.name) : s.stop_id}</strong>
              {"distance_m" in s && <small>{minutesAway(Number(s.distance_m), pace)} min</small>}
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
  pace,
}: {
  nearby: NearbyStop[];
  locate: () => void;
  message: string;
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
      <p role="status">{message}</p>
      <StationList stops={nearby} nearest pace={pace} />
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
const LABELS = ["Home", "Work"] as const;
const labelName = (label: (typeof LABELS)[number]) =>
  label === "Home" ? tr("Home", "Casa") : tr("Work", "Trabajo");
const watching = new Set<(places: Places) => void>();

function useShortcuts(): [Places, (places: Places) => void] {
  const [places, setPlaces] = useState(() => load<Places>("shortcuts", {}));
  useEffect(() => {
    watching.add(setPlaces);
    return () => {
      watching.delete(setPlaces);
    };
  }, []);
  return [
    places,
    (next) => {
      save("shortcuts", next);
      watching.forEach((show) => show(next));
    },
  ];
}

/** A new address for Home or Work, or none at all. */
function EditPlace({ label, onDone }: { label: (typeof LABELS)[number]; onDone: () => void }) {
  const [places, setPlaces] = useShortcuts();
  const name = labelName(label);
  return (
    <div className="edit-place">
      <PlaceField
        label={tr(`New address for ${name}`, `Nueva dirección de ${name}`)}
        placeholder={tr("Address or place", "Dirección o lugar")}
        value={null}
        allowMe={false}
        action={tr(`Save as ${name}`, `Guardar como ${name}`)}
        onChange={(place) => {
          if (place) setPlaces({ ...places, [label]: place });
          onDone();
        }}
      />
      <div className="edit-place__buttons">
        <button type="button" className="link-button" onClick={onDone}>
          {tr("Cancel", "Cancelar")}
        </button>
        <button
          type="button"
          className="link-button"
          onClick={() => {
            const next = { ...places };
            delete next[label];
            setPlaces(next);
            onDone();
          }}
        >
          {tr("Remove", "Eliminar")} {name}
        </button>
      </div>
    </div>
  );
}

/** Home and Work: go there, change them, or save the place just searched as one of them. */
export function Shortcuts({ planner }: { planner: Planner }) {
  const [places, setPlaces] = useShortcuts();
  const [editing, edit] = useState<(typeof LABELS)[number] | null>(null);
  if (editing) return <EditPlace key={editing} label={editing} onDone={() => edit(null)} />;
  return (
    <div className="shortcuts">
      {LABELS.map((label) => {
        const place = places[label];
        const to = planner.to;
        return (
          <div key={label}>
            {place && (
              <>
                <button className="saved-row" onClick={() => planner.setTo(place)}>
                  <strong>{labelName(label)}</strong> {endpointName(place)}
                </button>
                <button type="button" className="shortcuts__change" onClick={() => edit(label)}>
                  {tr("Change", "Cambiar")}
                  <span className="visually-hidden"> {labelName(label)}</span>
                </button>
              </>
            )}
            {!place && to && (
              <button className="link-button" onClick={() => setPlaces({ ...places, [label]: to })}>
                {tr("Save as", "Guardar como")} {labelName(label)}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Home and Work in Saved, where they can be changed or removed. */
export function SavedPlaces() {
  const [places] = useShortcuts();
  const [editing, edit] = useState<(typeof LABELS)[number] | null>(null);
  return (
    <>
      <h3>{tr("Home and Work", "Casa y trabajo")}</h3>
      {!LABELS.some((label) => places[label]) && (
        <p>
          {tr(
            "Search for a place in Plan, then save it under Filters and more.",
            "Busca un lugar en Viaje y guárdalo en Filtros y más.",
          )}
        </p>
      )}
      {LABELS.map((label) => {
        const place = places[label];
        if (!place) return null;
        if (editing === label)
          return <EditPlace key={label} label={label} onDone={() => edit(null)} />;
        return (
          <div className="saved-place" key={label}>
            <span>
              <strong>{labelName(label)}</strong> {endpointName(place)}
            </span>
            <button type="button" className="link-button" onClick={() => edit(label)}>
              {tr("Change", "Cambiar")}
              <span className="visually-hidden"> {labelName(label)}</span>
            </button>
          </div>
        );
      })}
    </>
  );
}
