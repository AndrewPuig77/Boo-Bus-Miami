import { tr } from "../language";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";

import { fetchPlaces, type LatLon, type Place } from "../api";
import { BusPicker, type LiveBuses } from "./BusPicker";
import { ModeIcon } from "./ModeIcon";
import { PlaceMap } from "./PlaceMap";
import { catalog, matches, combine, miles } from "../placeSearch";
import { locate, endpointName, recentPlaces, rememberPlace, type Endpoint } from "../usePlanner";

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

type Search =
  | { status: "idle" }
  | { status: "searching" }
  | { status: "done"; query: string; results: Place[] }
  | { status: "error" };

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
  const [search, setSearch] = useState<Search>({ status: "idle" });
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [local, setLocal] = useState<Place[]>([]);
  const [gps, setGps] = useState<LatLon>();
  const [selected, select] = useState<Place | null>(null);
  const [limit, setLimit] = useState(250);
  const request = useRef<AbortController | null>(null);
  const query = text.trim();
  const wantLocation = !allowMe && !origin && editing && query.length >= 3;
  useEffect(() => {
    if (!wantLocation || gps) return;
    let active = true;
    locate()
      .then((p) => {
        if (active) setGps(p);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [wantLocation, gps]);
  useEffect(() => {
    if (!editing || query.length < 3) return;
    let active = true;
    const timer = setTimeout(() => {
      void catalog().then((data) => {
        if (active) setLocal(matches(data, query, tr("Near ", "Cerca de ")));
      });
    }, 160);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [editing, query]);
  useEffect(() => () => request.current?.abort(), []);
  const anchor = origin ?? gps;
  const all = useMemo(
    () => combine(local, search.status === "done" ? search.results : [], anchor),
    [local, search, anchor],
  );
  const shown = useMemo(() => all.slice(0, limit), [all, limit]);
  const distance = (p: Place) =>
    anchor ? miles(anchor, p).toFixed(1) + tr(" miles", " millas") : null;
  function reset() {
    request.current?.abort();
    select(null);
    setLocal([]);
    setLimit(250);
    setSearch({ status: "idle" });
  }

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

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const query = text.trim();
    if (query.length < 3) return;
    if (local.length >= 20) {
      input.current?.blur();
      return;
    }
    request.current?.abort();
    const controller = (request.current = new AbortController());
    select(null);
    setSearch({ status: "searching" });
    try {
      const remote = await fetchPlaces(query, controller.signal);
      if (!controller.signal.aborted) setSearch({ status: "done", query, results: remote });
    } catch {
      if (!controller.signal.aborted) setSearch({ status: "error" });
    }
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
  const results = query.length >= 3 ? shown : recent;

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
            disabled={text.trim().length < 3 || search.status === "searching"}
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

      {query.length >= 3 && shown.length > 0 && (
        <>
          <div className="place-summary">
            {shown.length} {shown.length === 1 ? tr("place", "lugar") : tr("places", "lugares")}
            {anchor && shown.length > 1 && tr(" · closest first", " · más cercanos primero")}
          </div>
          <PlaceMap places={shown} selected={selected} select={select} />
          {selected && (
            <div className="place-confirm">
              <strong>
                {selected.name}
                {anchor && ` · ${distance(selected)} ${tr("away", "de distancia")}`}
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
      <ul
        key={query}
        hidden={!!selected}
        className="place__list"
        id={`${listId}-list`}
        aria-live="polite"
      >
        {!shown.length && allowMe && value?.kind !== "me" && (
          <li>
            <button type="button" className="place__option" onClick={() => choose({ kind: "me" })}>
              <span className="place__icon place__icon--me" aria-hidden />
              <span className="place__name">{tr("My location", "Mi ubicación")}</span>
            </button>
          </li>
        )}
        {!shown.length && buses && (
          <li>
            <button type="button" className="place__option" onClick={() => setRiding(true)}>
              <span className="place__icon place__icon--bus" aria-hidden>
                <ModeIcon train={false} />
              </span>
              <span className="place__name">
                {tr("I'm on a bus or train", "Voy en un autobús o tren")}
              </span>
            </button>
          </li>
        )}
        {!shown.length && onPickOnMap && (
          <li>
            <button type="button" className="place__option" onClick={onPickOnMap}>
              <span className="place__icon place__icon--pin" aria-hidden />
              <span className="place__name">{tr("Choose on the map", "Elegir en el mapa")}</span>
            </button>
          </li>
        )}
        {search.status === "idle" && recent.length > 0 && (
          <li className="place__group" aria-hidden>
            {tr("Recent", "Recientes")}
          </li>
        )}
        {results.map((p) => (
          <li key={`${p.name}|${p.address}|${p.lat}|${p.lon}`}>
            <button
              type="button"
              className="place__option"
              onClick={() => (shown.length ? select(p) : choose({ ...p, kind: "place" }))}
            >
              <span className="place__text">
                <span className="place__name">{p.name}</span>
                {p.address && <span className="place__address">{p.address}</span>}
              </span>
              {anchor && <strong className="place-distance">{distance(p)}</strong>}
            </button>
          </li>
        ))}
        {all.length > limit && (
          <li>
            <button className="place__option" type="button" onClick={() => setLimit(limit + 250)}>
              {tr("Show more", "Mostrar más")} ({all.length - limit})
            </button>
          </li>
        )}
        {search.status === "done" && all.length === 0 && (
          <li className="place__note">
            {tr("Nothing found for “", "Sin resultados para “")}
            {search.query}
            {onPickOnMap
              ? tr(
                  "” in Miami-Dade. Try a street address, or choose on the map.",
                  "” en Miami-Dade. Prueba una dirección o elige en el mapa.",
                )
              : tr(
                  "” in Miami-Dade. Try a street address.",
                  "” en Miami-Dade. Prueba una dirección.",
                )}
          </li>
        )}
        {!shown.length && search.status === "error" && (
          <li className="place__note" role="alert">
            {onPickOnMap
              ? tr(
                  "Place search isn't working right now. Choose on the map instead.",
                  "La búsqueda no está disponible. Elige en el mapa.",
                )
              : tr(
                  "Place search isn't working right now. Try again later.",
                  "La búsqueda no está disponible. Inténtalo más tarde.",
                )}
          </li>
        )}
        {!shown.length && search.status === "idle" && text.trim().length > 0 && (
          <li className="place__note">
            {tr("Press Search or Enter to look it up.", "Pulsa Buscar o Intro para buscar.")}
          </li>
        )}
      </ul>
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
