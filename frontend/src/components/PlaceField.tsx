import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import type { LatLon, Place } from "../api";
import { tr } from "../language";
import { usePlaceSearch } from "../usePlaceSearch";
import { endpointName, recentPlaces, rememberPlace, type Endpoint } from "../usePlanner";
import { BusPicker, type LiveBuses } from "./BusPicker";
import { PlaceMap } from "./PlaceMap";
import { PlaceOptions } from "./PlaceOptions";

interface Props {
  label: string;
  placeholder: string;
  value: Endpoint | null;
  onChange: (value: Endpoint | null) => void;
  allowMe: boolean;
  origin?: LatLon;
  onPickOnMap?: () => void;
  /** The button that accepts a search result, when it isn't for a trip. */
  action?: string;
  /** Offers "I'm on a bus or train", for the starting place. */
  buses?: LiveBuses;
  /** Told when the field opens or closes, so a tap on a bus can fill it. */
  onEditing?: (editing: boolean) => void;
}

/** Local suggestions as you type. Only an explicit submit calls the address service. */
export function PlaceField({
  label,
  placeholder,
  value,
  onChange,
  allowMe,
  onPickOnMap,
  action,
  origin,
  buses,
  onEditing,
}: Props) {
  const [riding, setRiding] = useState(false);
  const [editing, setEditing] = useState(value === null);
  const [text, setText] = useState("");
  const [selected, select] = useState<Place | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const found = usePlaceSearch({ text, active: editing, origin, useLocation: !allowMe });
  const { query, long, search, shown, distance } = found;
  const reset = () => {
    select(null);
    found.reset();
  };

  useEffect(() => {
    setEditing(value === null);
    setRiding(false);
  }, [value]);
  useEffect(() => {
    onEditing?.(editing);
    return () => onEditing?.(false);
  }, [editing]);

  const choose = (next: Endpoint) => {
    if (next.kind === "place") rememberPlace(next);
    setText("");
    reset();
    setEditing(false);
    onChange(next);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (found.submit()) select(null);
    // Everything is on screen already: put the keyboard away so it can be seen.
    else input.current?.blur();
  };

  if (!editing && value) {
    return (
      <div className="place">
        <span className="place__label">{label}</span>
        <button
          type="button"
          className="place__chosen"
          onClick={() => {
            setEditing(true);
            requestAnimationFrame(() => input.current?.focus());
          }}
        >
          <span className={`place__name ${value.kind === "me" ? "place__name--me" : ""}`}>
            {endpointName(value)}
          </span>
          {value.kind === "place" && value.address && (
            <span className="place__address">{value.address}</span>
          )}
          <span className="place__change">{tr("Change", "Cambiar")}</span>
        </button>
      </div>
    );
  }

  if (riding && buses && onPickOnMap)
    return (
      <div className="place place--editing">
        <span className="place__label">{label}</span>
        <BusPicker live={buses} onMap={onPickOnMap} onBack={() => setRiding(false)} />
      </div>
    );

  const recent = search.status === "idle" && !text ? recentPlaces() : [];
  const away = selected && distance(selected);

  return (
    <div className="place place--editing">
      <form className="place__form" role="search" onSubmit={submit}>
        <label className="place__label" htmlFor={`${listId}-input`}>
          {label}
        </label>
        <input
          ref={input}
          id={`${listId}-input`}
          className="place__input"
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          placeholder={placeholder}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            reset();
          }}
          aria-describedby={`${listId}-list`}
        />
        {query.length > 0 && (
          <button
            type="submit"
            className="place__search"
            disabled={!long || search.status === "searching"}
          >
            {search.status === "searching" ? "…" : tr("Search", "Buscar")}
          </button>
        )}
        {value && (
          <button
            type="button"
            className="place__cancel"
            onClick={() => {
              reset();
              setText("");
              setEditing(false);
            }}
          >
            {tr("Cancel", "Cancelar")}
          </button>
        )}
      </form>

      {long && shown.length > 0 && (
        <>
          <div className="place-summary">
            {shown.length} {shown.length === 1 ? tr("place", "lugar") : tr("places", "lugares")}
            {distance(shown[0]) &&
              shown.length > 1 &&
              tr(" · closest first", " · más cercanos primero")}
          </div>
          <PlaceMap places={shown} selected={selected} select={select} />
          {selected && (
            <div className="place-confirm">
              <strong>
                {selected.name}
                {away && ` · ${away} ${tr("away", "de distancia")}`}
              </strong>
              <div>{selected.address}</div>
              <button type="button" onClick={() => choose({ ...selected, kind: "place" })}>
                {action ?? (allowMe ? tr("Start here", "Salir de aquí") : tr("Go here", "Ir aquí"))}
              </button>
              <button type="button" onClick={() => select(null)}>
                {tr("Back to list", "Volver a la lista")}
              </button>
            </div>
          )}
        </>
      )}
      <PlaceOptions
        found={found}
        recent={recent}
        hidden={!!selected}
        id={`${listId}-list`}
        onChoose={(p) => (shown.length ? select(p) : choose({ ...p, kind: "place" }))}
        onMe={allowMe && value?.kind !== "me" ? () => choose({ kind: "me" }) : undefined}
        onBus={buses ? () => setRiding(true) : undefined}
        onMap={onPickOnMap}
      />
      {!!shown.length && (
        <a
          className="place-source"
          href="https://www.openstreetmap.org/copyright"
          target="_blank"
          rel="noreferrer"
        >
          © OpenStreetMap contributors · ODbL
        </a>
      )}
    </div>
  );
}
