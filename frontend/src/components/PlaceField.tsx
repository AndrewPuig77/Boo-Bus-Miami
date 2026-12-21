import { tr } from "../language";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { fetchPlaces, type Place } from "../api";
import { endpointName, recentPlaces, rememberPlace, type Endpoint } from "../usePlanner";

interface Props {
  label: string;
  placeholder: string;
  value: Endpoint | null;
  onChange: (value: Endpoint | null) => void;
  allowMe: boolean;
  onPickOnMap: () => void;
}

type Search =
  | { status: "idle" }
  | { status: "searching" }
  | { status: "done"; query: string; results: Place[] }
  | { status: "error" };

/**
 * One end of a trip: a chosen place, or a search box. The search runs when you press
 * Enter or Search, not on every keystroke: the free place lookup asks for that.
 */
export function PlaceField({ label, placeholder, value, onChange, allowMe, onPickOnMap }: Props) {
  const [editing, setEditing] = useState(value === null);
  const [text, setText] = useState("");
  const [search, setSearch] = useState<Search>({ status: "idle" });
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  useEffect(() => setEditing(value === null), [value]);

  const choose = (next: Endpoint) => {
    if (next.kind === "place") rememberPlace(next);
    setText("");
    setSearch({ status: "idle" });
    onChange(next);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const query = text.trim();
    if (query.length < 3) return;
    setSearch({ status: "searching" });
    try {
      setSearch({ status: "done", query, results: await fetchPlaces(query) });
    } catch {
      setSearch({ status: "error" });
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

  const recent = search.status === "idle" && !text ? recentPlaces() : [];
  const results = search.status === "done" ? search.results : recent;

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
            if (search.status !== "searching") setSearch({ status: "idle" });
          }}
          aria-describedby={`${listId}-list`}
        />
        <button
          type="submit"
          className="place__search"
          disabled={text.trim().length < 3 || search.status === "searching"}
        >
          {search.status === "searching" ? "…" : tr("Search", "Buscar")}
        </button>
        {value && (
          <button
            type="button"
            className="place__cancel"
            aria-label={tr("Keep the current choice", "Mantener la selección")}
            onClick={() => setEditing(false)}
          >
            ×
          </button>
        )}
      </form>

      <ul className="place__list" id={`${listId}-list`} aria-live="polite">
        {allowMe && value?.kind !== "me" && (
          <li>
            <button type="button" className="place__option" onClick={() => choose({ kind: "me" })}>
              <span className="place__icon place__icon--me" aria-hidden />
              <span className="place__name">{tr("My location", "Mi ubicación")}</span>
            </button>
          </li>
        )}
        <li>
          <button type="button" className="place__option" onClick={onPickOnMap}>
            <span className="place__icon place__icon--pin" aria-hidden />
            <span className="place__name">{tr("Choose on the map", "Elegir en el mapa")}</span>
          </button>
        </li>
        {search.status === "idle" && recent.length > 0 && (
          <li className="place__group" aria-hidden>
            {tr("Recent", "Recientes")}
          </li>
        )}
        {results.map((p) => (
          <li key={`${p.name}|${p.address}|${p.lat}`}>
            <button
              type="button"
              className="place__option"
              onClick={() => choose({ kind: "place", ...p })}
            >
              <span className="place__text">
                <span className="place__name">{p.name}</span>
                {p.address && <span className="place__address">{p.address}</span>}
              </span>
            </button>
          </li>
        ))}
        {search.status === "done" && search.results.length === 0 && (
          <li className="place__note">
            {tr("Nothing found for “", "Sin resultados para “")}
            {search.query}
            {tr(
              "” in Miami-Dade. Try a street address, or choose on the map.",
              "” en Miami-Dade. Prueba una dirección o elige en el mapa.",
            )}
          </li>
        )}
        {search.status === "error" && (
          <li className="place__note" role="alert">
            {tr(
              "Place search isn't working right now. Choose on the map instead.",
              "La búsqueda no está disponible. Elige en el mapa.",
            )}
          </li>
        )}
        {search.status === "idle" && text.trim().length > 0 && (
          <li className="place__note">
            {tr("Press Search or Enter to look it up.", "Pulsa Buscar o Intro para buscar.")}
          </li>
        )}
      </ul>
    </div>
  );
}
