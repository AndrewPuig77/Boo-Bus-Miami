import { tr } from "../language";
import { DomEvent, type CircleMarker as LeafletCircleMarker } from "leaflet";
import { useEffect, useRef } from "react";
import { Circle, CircleMarker, Popup, useMap } from "react-leaflet";

import { fetchNearbyStops, type NearbyStop, type Route } from "../api";
import { tidyName } from "../format";
import { minutesAway, type Pace } from "../ranking";
import { CLEAR_OF_CONTROLS } from "./popups";
import { RouteBadge } from "./RouteBadge";
import { StopDepartures } from "./StopLayer";
import { reducedMotion } from "../display";

export type LocationState =
  | { kind: "idle" }
  | { kind: "locating" }
  | { kind: "found"; lat: number; lon: number; accuracy: number; stops: NearbyStop[] }
  | { kind: "error"; message: string };

const MAX_ROUTE_BADGES = 4;

function errorMessage(err: GeolocationPositionError): string {
  if (err.code === err.PERMISSION_DENIED) {
    return tr(
      "Location is blocked. Allow it for this site in your browser settings.",
      "Ubicación bloqueada. Permite el acceso en la configuración del navegador.",
    );
  }
  if (err.code === err.TIMEOUT)
    return tr(
      "Finding your location took too long. Try again.",
      "Se agotó el tiempo de espera. Inténtalo de nuevo.",
    );
  return tr("Couldn't find your location.", "No se encontró tu ubicación.");
}

/** "Near me": a button that shows where you are and the stops within walking distance. */
export function NearMe({
  routes,
  state,
  setState,
  request,
  pace,
}: {
  routes: Map<string, Route>;
  state: LocationState;
  setState: (value: LocationState) => void;
  request: number;
  pace: Pace;
}) {
  const map = useMap();
  const lastRequest = useRef(0);
  const nearest = useRef<LeafletCircleMarker | null>(null);
  const controls = useRef<HTMLDivElement>(null);

  // Taps on the button must not reach the map, which would clear the selected route.
  useEffect(() => {
    if (!controls.current) return;
    DomEvent.disableClickPropagation(controls.current);
    DomEvent.disableScrollPropagation(controls.current);
  }, []);

  const locate = () => {
    if (!("geolocation" in navigator)) {
      setState({
        kind: "error",
        message: tr(
          "This browser can't share your location.",
          "Este navegador no puede compartir tu ubicación.",
        ),
      });
      return;
    }
    setState({ kind: "locating" });
    navigator.geolocation.getCurrentPosition(
      async ({ coords }) => {
        const { latitude: lat, longitude: lon, accuracy } = coords;
        map.flyTo([lat, lon], 16, {
          duration: 0.8,
          animate: !reducedMotion(),
        });
        try {
          const stops = await fetchNearbyStops(lat, lon);
          setState({ kind: "found", lat, lon, accuracy, stops });
        } catch {
          setState({
            kind: "error",
            message: tr(
              "Could not load nearby stops.",
              "No se pudieron cargar las paradas cercanas.",
            ),
          });
        }
      },
      (err) => setState({ kind: "error", message: errorMessage(err) }),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  };

  useEffect(() => {
    if (request === lastRequest.current) return;
    lastRequest.current = request;
    locate();
  }, [request]);

  // Open the closest stop's next buses once the map has arrived.
  const found = state.kind === "found" ? state : null;
  useEffect(() => {
    if (
      !found?.stops.length ||
      (document.querySelector(".dock") && document.querySelector(".panel:not(.panel--minimized)"))
    )
      return;
    const t = window.setTimeout(() => nearest.current?.openPopup(), 900);
    return () => window.clearTimeout(t);
  }, [found]);

  const clear = () => setState({ kind: "idle" });

  return (
    <>
      <div className="near-me" ref={controls}>
        {state.kind === "error" && (
          <p className="near-me__note" role="alert">
            {state.message}
          </p>
        )}
        {found && found.stops.length === 0 && (
          <p className="near-me__note">
            {tr("No bus stops within a 10-minute walk.", "No hay paradas a 10 minutos a pie.")}
          </p>
        )}
        {found ? (
          <button type="button" className="near-me__button" onClick={clear}>
            <span className="near-me__icon" aria-hidden>
              ×
            </span>
            {tr("Hide my location", "Ocultar mi ubicación")}
          </button>
        ) : (
          <button
            type="button"
            className="near-me__button"
            onClick={locate}
            disabled={state.kind === "locating"}
          >
            <span className="near-me__icon near-me__icon--target" aria-hidden />
            {state.kind === "locating"
              ? tr("Finding you…", "Buscando tu ubicación…")
              : tr("Near me", "Cerca de mí")}
          </button>
        )}
      </div>

      {found && (
        <>
          <Circle
            center={[found.lat, found.lon]}
            radius={found.accuracy}
            pathOptions={{ color: "#2563eb", weight: 1, fillOpacity: 0.08 }}
            interactive={false}
          />
          <CircleMarker
            center={[found.lat, found.lon]}
            radius={8}
            pathOptions={{ color: "#ffffff", weight: 3, fillColor: "#2563eb", fillOpacity: 1 }}
            interactive={false}
          />
          {found.stops.map((s, i) => (
            <CircleMarker
              key={s.stop_id}
              ref={i === 0 ? nearest : undefined}
              center={[s.lat, s.lon]}
              radius={7}
              bubblingMouseEvents={false}
              pathOptions={{ color: "#1e293b", weight: 3, fillColor: "#ffffff", fillOpacity: 1 }}
            >
              <Popup {...CLEAR_OF_CONTROLS}>
                <div className="near-stop">
                  <div className="near-stop__meta">
                    {minutesAway(s.distance_m, pace)} {tr("min walk ·", "min a pie ·")}{" "}
                    {s.route_ids.slice(0, MAX_ROUTE_BADGES).map((id) => {
                      const r = routes.get(id);
                      return r ? <RouteBadge key={id} route={r} /> : null;
                    })}
                    {s.route_ids.length > MAX_ROUTE_BADGES &&
                      ` +${s.route_ids.length - MAX_ROUTE_BADGES}`}
                  </div>
                  <StopDepartures stop={{ ...s, name: s.name && tidyName(s.name) }} />
                </div>
              </Popup>
            </CircleMarker>
          ))}
        </>
      )}
    </>
  );
}
