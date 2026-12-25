import { divIcon, latLngBounds } from "leaflet";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Circle,
  CircleMarker,
  MapContainer,
  Marker,
  Polyline,
  TileLayer,
  Tooltip,
  useMap,
  useMapEvents,
} from "react-leaflet";

import { fetchRidePath } from "../api";
import { capital, clockTime, markerName, rideName, tidyName } from "../format";
import { lineFrom } from "../arrows";
import { formatAge } from "../freshness";
import { tr } from "../language";
import { onReturn } from "../onReturn";
import {
  busSignal,
  PLACE_OLD_AFTER_S,
  situation,
  type BusSignal,
  type SharedLeg,
  type SharedView,
} from "../share";
import { useNow } from "../useLiveVehicles";
import { ArrivedBus } from "./BooBus";
import { isTrain, markerHtml } from "./ModeIcon";
import { RideIcon } from "./TripChoice";

const EVERY_MS = 10_000;
const OUT_OF_TOUCH_S = 60;
const RIDER = "#2563eb";
const OLD = "#64748b";
type Pt = [number, number];
const MIAMI: Pt = [25.77, -80.25];

interface Seen {
  view: SharedView;
  /** When it arrived, by this phone's clock. */
  at: number;
}

/** Asks for the ride every few seconds, and at once when someone comes back to the page. */
function useShared(id: string): { seen: Seen | null; ended: boolean; failed: boolean } {
  const [seen, setSeen] = useState<Seen | null>(null);
  const [ended, setEnded] = useState(!id);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setSeen(null);
    setFailed(false);
    setEnded(!id);
    if (!id) return;
    let done = false;
    let asked = 0;
    const ask = async () => {
      if (done || document.hidden || Date.now() - asked < EVERY_MS - 500) return;
      asked = Date.now();
      try {
        // The id stays out of the address asked for, which ends up in server logs.
        const response = await fetch("/api/shares/view", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
          signal: AbortSignal.timeout(EVERY_MS),
        });
        if (done) return;
        if (response.status === 404 || response.status === 422) {
          done = true;
          return setEnded(true);
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const view = (await response.json()) as SharedView;
        // Phones often type names in lower case.
        if (view.name) view.name = capital(view.name);
        if (done) return;
        setSeen({ view, at: Date.now() });
        setFailed(false);
      } catch {
        if (!done) setFailed(true);
      }
    };
    ask();
    const stop = onReturn(ask);
    return () => {
      done = true;
      stop();
    };
  }, [id]);
  return { seen, ended, failed };
}

const lines = new Map<string, Pt[]>();

/** The streets each ride still follows. Fetched once: a moving bus only shortens its line. */
function useLines(rides: SharedLeg[]): (ride: SharedLeg) => Pt[] {
  const [, redraw] = useState(0);
  const keys = rides.map((r) => (r.path ? `${r.trip_id}|${r.path[1]}` : "")).join();
  useEffect(() => {
    let current = true;
    for (const { trip_id, path } of rides) {
      if (!path || path[0] >= path[1]) continue;
      const key = `${trip_id}|${path[1]}`;
      if (lines.has(key)) continue;
      fetchRidePath(trip_id, path[0], path[1])
        .then((line) => {
          lines.set(key, line);
          if (current) redraw((n) => n + 1);
        })
        .catch(() => {}); // The bus and the destination are enough.
    }
    return () => {
      current = false;
    };
  }, [keys]);
  return (r) => (r.path && lines.get(`${r.trip_id}|${r.path[1]}`)) || [];
}

/** Keeps everything in view until the viewer moves the map themselves. */
function Fit({ points, step }: { points: Pt[]; step: string }) {
  const map = useMap();
  const moved = useRef(false);
  useMapEvents({ dragstart: () => void (moved.current = true) });
  const last = useRef("");
  useEffect(() => {
    if (!points.length) return;
    // A new part of the trip is worth showing even so.
    if (last.current !== step) moved.current = false;
    else if (moved.current || points.every((p) => map.getBounds().contains(p))) return;
    last.current = step;
    map.fitBounds(latLngBounds(points), {
      padding: [44, 44],
      maxZoom: 15,
      // Leaflet skips a move asked for during an animated one, as when both lines load at once.
      animate: false,
    });
  }, [points, step, map]);
  useEffect(() => {
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [map]);
  return null;
}

function SharedMap({
  view,
  signal,
  placeOld,
}: {
  view: SharedView;
  signal: BusSignal;
  placeOld: boolean;
}) {
  const { bus, destination, location, ride } = view;
  const now = view.rides[ride];
  const lineOf = useLines(view.rides);
  const shownBus = signal === "none" ? null : bus;
  const drawn = view.rides.map((r, i) => {
    const line = lineOf(r);
    if (!r.path || line.length < 2) return [];
    return i === ride && bus ? lineFrom(line, [bus.lat, bus.lon]) : line;
  });
  const points = useMemo<Pt[]>(
    () =>
      [shownBus, destination, location]
        .filter((p) => !!p)
        .map((p): Pt => [p.lat, p.lon])
        .concat(drawn.flatMap((l) => (l.length ? [l[0], l[l.length - 1]] : []))),
    [view, drawn.map((l) => l.length > 0).join()],
  );
  const color = signal === "live" ? `#${now.route.color ?? "334155"}` : OLD;
  return (
    <MapContainer center={MIAMI} zoom={11} className="shared__map" zoomControl={false} preferCanvas>
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        maxZoom={19}
      />
      <Fit
        points={points}
        step={`${ride}${view.phase}${!!shownBus}${!!location}${drawn.filter((l) => l.length).length}`}
      />
      {view.rides.map(
        (r, i) =>
          drawn[i].length > 1 && (
            <Polyline
              key={`${r.trip_id}-edge`}
              positions={drawn[i]}
              interactive={false}
              pathOptions={{ color: "#ffffff", weight: 9, opacity: 0.9 }}
            />
          ),
      )}
      {view.rides.map(
        (r, i) =>
          drawn[i].length > 1 && (
            <Polyline
              key={r.trip_id}
              positions={drawn[i]}
              interactive={false}
              pathOptions={{ color: `#${r.route.color ?? "334155"}`, weight: 5 }}
            />
          ),
      )}
      {destination && (
        <CircleMarker
          center={[destination.lat, destination.lon]}
          radius={9}
          interactive={false}
          pathOptions={{ color: "#ffffff", weight: 3, fillColor: "#0f172a", fillOpacity: 1 }}
        >
          <Tooltip permanent direction="bottom" offset={[0, 8]}>
            {destination.name ? tidyName(destination.name) : tr("Destination", "Destino")}
          </Tooltip>
        </CircleMarker>
      )}
      {location && (
        <>
          <Circle
            center={[location.lat, location.lon]}
            radius={location.accuracy}
            interactive={false}
            pathOptions={{ color: placeOld ? OLD : RIDER, weight: 1, fillOpacity: 0.08 }}
          />
          <CircleMarker
            key={placeOld ? "old" : "new"}
            center={[location.lat, location.lon]}
            radius={9}
            interactive={false}
            pathOptions={{
              color: "#ffffff",
              weight: 3,
              fillColor: placeOld ? OLD : RIDER,
              fillOpacity: 1,
            }}
          >
            <Tooltip permanent direction="top" offset={[0, -8]}>
              {view.name ?? tr("Rider", "Pasajero")}
            </Tooltip>
          </CircleMarker>
        </>
      )}
      {shownBus && (
        <Marker
          position={[shownBus.lat, shownBus.lon]}
          icon={divIcon({
            className: "vehicle-marker",
            html: markerHtml(
              isTrain(now.route_type),
              markerName(now.route),
              color,
              `vehicle--taking vehicle--close ${signal === "live" ? "" : "vehicle--faded"}`,
            ),
            iconSize: [0, 0],
          })}
          zIndexOffset={500}
          interactive={false}
          keyboard={false}
        />
      )}
    </MapContainer>
  );
}

/** The headline, and a note when it's less than certain. */
function words(view: SharedView, now: number): { title: string; note?: string } {
  const who = view.name;
  const The = who ?? tr("The rider", "El pasajero");
  const leg = view.rides[view.ride];
  const bus = rideName(leg.route, leg.route_type);
  const elBus = leg.route_type === 3 ? "el " + bus : bus;
  const unsure = who
    ? tr(`${who}'s phone hasn't confirmed it yet.`, `El teléfono de ${who} aún no lo confirma.`)
    : tr("Their phone hasn't confirmed it yet.", "Su teléfono aún no lo confirma.");
  switch (situation(view, now)) {
    case "arrived":
      return { title: tr(`${The} arrived`, `${The} llegó`) };
    case "riding":
      return { title: tr(`${The} is on ${bus}`, `${The} va en ${elBus}`) };
    case "waiting":
      return { title: tr(`${The} is waiting for ${bus}`, `${The} espera ${elBus}`) };
    case "to_stop":
      return { title: tr(`${The} is walking to ${bus}`, `${The} camina hacia ${elBus}`) };
    case "last_walk":
      return {
        title: tr(`${The} got off and is walking`, `${The} ya bajó y va a pie`),
      };
    case "maybe_on":
      return {
        title: tr(`${The} is probably on ${bus}`, `${The} probablemente va en ${elBus}`),
        note: tr("It has left the stop. ", "Ya salió de la parada. ") + unsure,
      };
    case "passed":
      return {
        title: tr(`${The} has probably gotten off`, `${The} probablemente ya bajó`),
        note: capital(bus) + tr(" has passed the stop. ", " ya pasó por la parada. ") + unsure,
      };
    case "overdue":
      return {
        title: tr(`${The} should be there by now`, `${The} ya debería haber llegado`),
        note: unsure,
      };
  }
}

function signalNote(signal: BusSignal, view: SharedView, since: number): string | undefined {
  const leg = view.rides[view.ride];
  const bus = capital(rideName(leg.route, leg.route_type));
  if (signal === "lost" && view.bus)
    return tr(
      `${bus} has no GPS signal right now. This happens often. Last seen ${formatAge(view.bus.gps_age_s + since)}.`,
      `${bus} no tiene señal GPS ahora. Pasa a menudo. Visto ${formatAge(view.bus.gps_age_s + since)}.`,
    );
  if (signal === "unseen")
    return view.phase === "riding"
      ? tr(
          `We can't see ${rideName(leg.route, leg.route_type)} right now. It may have finished its run or lost its GPS signal. Times are from the schedule.`,
          `No vemos ${rideName(leg.route, leg.route_type)} ahora. Quizás terminó su recorrido o perdió la señal GPS. Las horas son del horario.`,
        )
      : tr(`${bus} isn't on the map yet.`, `${bus} aún no aparece en el mapa.`);
  if (signal === "no_data")
    return tr(
      "Live bus positions aren't available right now. Times are from the schedule.",
      "Las posiciones en vivo no están disponibles ahora. Las horas son del horario.",
    );
}

function Card({ seen, failed, now }: { seen: Seen; failed: boolean; now: number }) {
  const { view } = seen;
  const since = Math.max(0, (now - seen.at) / 1000);
  const serverNow = Date.parse(view.server_time) + since * 1000;
  const signal = busSignal(view, since);
  const { title, note } = words(view, serverNow);
  // Nothing is still coming, so the bus and its signal no longer matter.
  const overdue = situation(view, serverNow) === "overdue";
  const lost = failed && since > OUT_OF_TOUCH_S;
  const trouble = lost
    ? tr(
        `Can't update right now. This is from ${formatAge(since)}. Trying again…`,
        `No se puede actualizar ahora. Esto es de ${formatAge(since)}. Reintentando…`,
      )
    : overdue
      ? undefined
      : signalNote(signal, view, since);
  const to = view.destination?.name && tidyName(view.destination.name);
  if (view.phase === "arrived")
    return (
      <div className="shared__card shared__card--done">
        <ArrivedBus />
        <h1>{title}</h1>
        {to && <p>{to}</p>}
        <small>
          {tr(
            "This shared ride is over. The link will stop working soon.",
            "Este viaje compartido terminó. El enlace dejará de funcionar pronto.",
          )}
        </small>
        <Home />
      </div>
    );
  return (
    <div className="shared__card">
      <h1 aria-live="polite">{title}</h1>
      {note && <p>{note}</p>}
      {trouble && <p className="shared__note">{trouble}</p>}
      <p>
        {overdue
          ? to
            ? tr(`Was expected at ${to} about`, `Se esperaba en ${to} a las`)
            : tr("Was expected about", "Se esperaba a las")
          : to
            ? tr(`Should be at ${to} about`, `Llegaría a ${to} a las`)
            : tr("Should arrive about", "Llegaría a las")}
        <strong className="shared__time">{clockTime(view.arrive_at)}</strong>
      </p>
      {view.tight && !overdue && (
        <p>
          {tr(
            "The next bus may leave first, so this time could change.",
            "El próximo autobús podría salir antes, así que la hora puede cambiar.",
          )}
        </p>
      )}
      {view.phase !== "last_walk" && !overdue && (
        <ol className="shared__rides">
          {view.rides.slice(view.ride).map((r, i) => (
            <li key={r.trip_id}>
              <RideIcon leg={r} />
              <span>
                {i > 0
                  ? tr("After that", "Después")
                  : view.phase === "riding"
                    ? tr("Now", "Ahora")
                    : tr("First", "Primero")}
              </span>
            </li>
          ))}
        </ol>
      )}
      {signal === "live" && view.bus && !lost && !overdue && (
        <small>
          {tr("Bus seen ", "Autobús visto ")}
          {formatAge(view.bus.gps_age_s + since)}
        </small>
      )}
      {view.location && (
        <small>
          {tr("Location of ", "Ubicación de ")}
          {view.name ?? tr("the rider", "el pasajero")}: {formatAge(view.location.age_s + since)}
        </small>
      )}
      <Home />
    </div>
  );
}

const Home = () => (
  <a className="shared__home" href="/">
    {tr("Plan your own trip with Boo Bus Miami", "Planea tu viaje con Boo Bus Miami")}
  </a>
);

function idFromUrl() {
  return window.location.hash.slice(1);
}

/** The page behind a shared link: one rider's bus, and when they should arrive. */
export function SharedRide() {
  const [id, setId] = useState(idFromUrl);
  useEffect(() => {
    const change = () => setId(idFromUrl());
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  const { seen, ended, failed } = useShared(id);
  // Counts up between answers.
  useNow(1000);
  const now = Date.now();
  // Someone who saw the arrival can leave the page open: it stays true.
  const over = ended && seen?.view.phase !== "arrived";
  const since = seen ? (now - seen.at) / 1000 : 0;
  return (
    <main className="shared">
      <header className="shared__top">
        <strong>Boo Bus Miami</strong>
        <span>{tr("Shared ride", "Viaje compartido")}</span>
      </header>
      {over ? (
        <div className="shared__card shared__card--done">
          <h1>{tr("This shared ride has ended", "Este viaje compartido terminó")}</h1>
          <p>
            {tr(
              "The trip is over, or the rider stopped sharing it.",
              "El viaje terminó o el pasajero dejó de compartirlo.",
            )}
          </p>
          <Home />
        </div>
      ) : seen ? (
        <>
          <SharedMap
            view={seen.view}
            signal={busSignal(seen.view, since)}
            placeOld={!!seen.view.location && seen.view.location.age_s + since > PLACE_OLD_AFTER_S}
          />
          <Card seen={seen} failed={failed} now={now} />
        </>
      ) : (
        <div className="shared__card shared__card--done" role="status">
          <p>
            {failed
              ? tr(
                  "Can't open this ride right now. Trying again…",
                  "No se puede abrir este viaje ahora. Reintentando…",
                )
              : tr("Opening the shared ride…", "Abriendo el viaje compartido…")}
          </p>
        </div>
      )}
    </main>
  );
}
