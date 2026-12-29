import type { ReactNode } from "react";

import type { Place } from "../api";
import { tr } from "../language";
import type { PlaceSearch } from "../usePlaceSearch";
import { ModeIcon } from "./ModeIcon";

/** One of the ways to choose a place without typing. */
function Shortcut({
  icon,
  onClick,
  picture,
  children,
}: {
  icon: "me" | "bus" | "pin";
  onClick: () => void;
  picture?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li>
      <button type="button" className="place__option" onClick={onClick}>
        <span className={`place__icon place__icon--${icon}`} aria-hidden>
          {picture}
        </span>
        <span className="place__name">{children}</span>
      </button>
    </li>
  );
}

/** Below the box: shortcuts and recent places at first, then what the search found. */
export function PlaceOptions({
  found,
  recent,
  hidden,
  id,
  onChoose,
  onMe,
  onBus,
  onMap,
}: {
  found: PlaceSearch;
  /** Shown until something is typed. */
  recent: Place[];
  hidden: boolean;
  id: string;
  onChoose: (place: Place) => void;
  /** These three are missing when they can't be chosen here. */
  onMe?: () => void;
  onBus?: () => void;
  onMap?: () => void;
}) {
  const { query, shown, distance } = found;
  const empty = !shown.length;
  return (
    <ul key={query} hidden={hidden} className="place__list" id={id} aria-live="polite">
      {empty && onMe && (
        <Shortcut icon="me" onClick={onMe}>
          {tr("My location", "Mi ubicación")}
        </Shortcut>
      )}
      {empty && onBus && (
        <Shortcut icon="bus" onClick={onBus} picture={<ModeIcon train={false} />}>
          {tr("I'm on a bus or train", "Voy en un autobús o tren")}
        </Shortcut>
      )}
      {empty && onMap && (
        <Shortcut icon="pin" onClick={onMap}>
          {tr("Choose on the map", "Elegir en el mapa")}
        </Shortcut>
      )}
      {recent.length > 0 && (
        <li className="place__group" aria-hidden>
          {tr("Recent", "Recientes")}
        </li>
      )}
      {(found.long ? shown : recent).map((p) => {
        const away = distance(p);
        return (
          <li key={`${p.name}|${p.address}|${p.lat}|${p.lon}`}>
            <button type="button" className="place__option" onClick={() => onChoose(p)}>
              <span className="place__text">
                <span className="place__name">{p.name}</span>
                {p.address && <span className="place__address">{p.address}</span>}
              </span>
              {away && <strong className="place-distance">{away}</strong>}
            </button>
          </li>
        );
      })}
      {found.hidden > 0 && (
        <li>
          <button className="place__option" type="button" onClick={found.showMore}>
            {tr("Show more", "Mostrar más")} ({found.hidden})
          </button>
        </li>
      )}
      {empty && <SearchNote found={found} onMap={!!onMap} />}
    </ul>
  );
}

/** Why there's nothing to choose yet. */
function SearchNote({ found: { search, query }, onMap }: { found: PlaceSearch; onMap: boolean }) {
  if (search.status === "done")
    return (
      <li className="place__note">
        {tr("Nothing found for “", "Sin resultados para “")}
        {search.query}
        {onMap
          ? tr(
              "” in Miami-Dade. Try a street address, or choose on the map.",
              "” en Miami-Dade. Prueba una dirección o elige en el mapa.",
            )
          : tr("” in Miami-Dade. Try a street address.", "” en Miami-Dade. Prueba una dirección.")}
      </li>
    );
  if (search.status === "error")
    return (
      <li className="place__note" role="alert">
        {onMap
          ? tr(
              "Place search isn't working right now. Choose on the map instead.",
              "La búsqueda no está disponible. Elige en el mapa.",
            )
          : tr(
              "Place search isn't working right now. Try again later.",
              "La búsqueda no está disponible. Inténtalo más tarde.",
            )}
      </li>
    );
  if (search.status === "idle" && query)
    return (
      <li className="place__note">
        {tr("Press Search or Enter to look it up.", "Pulsa Buscar o Intro para buscar.")}
      </li>
    );
  return null;
}
