import { useEffect, useState } from "react";

import { tr } from "../language";
import { load, save } from "../storage";
import { endpointName, type Endpoint, type Planner } from "../usePlanner";
import { PlaceField } from "./PlaceField";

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
        label={
          places[label]
            ? tr(`New address for ${name}`, `Nueva dirección de ${name}`)
            : tr(`Address for ${name}`, `Dirección de ${name}`)
        }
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
        {places[label] && (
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
        )}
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
      {LABELS.map((label) => {
        const place = places[label];
        if (editing === label)
          return <EditPlace key={label} label={label} onDone={() => edit(null)} />;
        if (!place)
          return (
            <button key={label} type="button" className="big-button" onClick={() => edit(label)}>
              +{" "}
              {label === "Home"
                ? tr("Add Home", "Agregar casa")
                : tr("Add Work", "Agregar trabajo")}
            </button>
          );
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
