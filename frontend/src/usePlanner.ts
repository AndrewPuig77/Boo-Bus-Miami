// Trip planner state: where from, where to, and the trips found between them.

import { useEffect, useMemo, useRef, useState } from "react";

import {
  fetchPlan,
  type LatLon,
  type Place,
  type Plan,
  type Route,
  type Start,
  type VehicleDelays,
} from "./api";
import { rideName } from "./format";
import { tr } from "./language";
import { defaults, journeyKey, rank, settle, type Lost, type Preferences } from "./ranking";
import { load, save } from "./storage";

export type Endpoint =
  | { kind: "me" }
  | ({ kind: "place" } & Place)
  | { kind: "pin"; lat: number; lon: number }
  // On a bus or train now. lat and lon are where it was when it was chosen.
  | {
      kind: "bus";
      trip_id: string;
      route: Pick<Route, "route_id" | "short_name" | "route_type">;
      toward?: string;
      lat: number;
      lon: number;
      get_off?: number;
    };

export type PlanState =
  | { status: "idle" }
  | { status: "locating" }
  | { status: "loading" }
  // savedAt: shown from this phone's copy because the network failed (ms since epoch).
  | { status: "done"; plan: Plan; from: Start; to: LatLon; savedAt?: number }
  | { status: "error"; message: string };
/** A search that found an answer, even if it's that there are no trips. */
export type DonePlan = Extract<PlanState, { status: "done" }>;

type PickTarget = "from" | "to";

const RECENT = "recentPlaces";
// The last trip found, so it can still be shown with no signal.
const SAVED_TRIP = "savedTrip";
const MAX_RECENT = 5;

export function endpointName(e: Endpoint): string {
  if (e.kind === "me") return tr("My location", "Mi ubicación");
  if (e.kind === "pin") return tr("Point on the map", "Punto en el mapa");
  if (e.kind === "bus") {
    const name = rideName(e.route, e.route.route_type);
    const city = e.route.route_type === 3 && name.endsWith(" bus");
    return (
      (city ? "On the " : e.route.route_type === 3 ? tr("On ", "En el ") : tr("On ", "En ")) +
      name +
      (e.toward ? tr(" toward ", " hacia ") + e.toward : "")
    );
  }
  return e.name;
}

export function recentPlaces(): Place[] {
  return load<Place[]>(RECENT, []);
}

export function rememberPlace(place: Place): void {
  const others = recentPlaces().filter((p) => p.name !== place.name || p.address !== place.address);
  save(RECENT, [place, ...others].slice(0, MAX_RECENT));
}

interface SavedTrip {
  from: Endpoint;
  to: Endpoint;
  start: Start;
  plan: Plan;
  savedAt: number;
  /** Minutes of walking agreed to for this trip, beyond the usual limit. */
  farther?: number;
}

/** The saved trip, if any of its options hasn't arrived yet. */
function savedTrip(): SavedTrip | null {
  const saved = load<SavedTrip | null>(SAVED_TRIP, null);
  if (!saved?.plan?.options) return null;
  const lastArrival = Math.max(0, ...saved.plan.options.map((o) => Date.parse(o.arrive_at)));
  return lastArrival > Date.now() ? saved : null;
}

/** The saved live info is old, so it is dropped rather than shown as current. */
function withoutLive(plan: Plan): Plan {
  const live = {
    status: "unknown",
    vehicle_id: null,
    delay_s: null,
    route_running_late_s: null,
  } as const;
  return {
    ...plan,
    mode: "down",
    options: plan.options
      .filter(
        (o) =>
          !o.legs.some((l) => l.type === "bus" && (l.live.possible_no_show || l.live.ghost_reason)),
      )
      .map((o) => ({
        ...o,
        legs: o.legs.map((leg) =>
          leg.type === "bus"
            ? { ...leg, live, next_departure_gap_s: null, forecast: undefined }
            : leg,
        ),
      })),
  };
}

const sameEndpoint = (a: Endpoint, b: Endpoint) => JSON.stringify(a) === JSON.stringify(b);

class PlanError extends Error {}

export function locate(maxAgeMs = 60_000): Promise<LatLon> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {
      reject(
        new PlanError(
          tr(
            "This browser can't share your location. Type a starting place.",
            "Tu navegador no puede compartir tu ubicación. Escribe un origen.",
          ),
        ),
      );
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lon: coords.longitude }),
      (err) =>
        reject(
          new PlanError(
            err.code === err.PERMISSION_DENIED
              ? tr(
                  "Location is blocked. Allow it for this site, or type a starting place.",
                  "Ubicación bloqueada. Permite el acceso o escribe un origen.",
                )
              : tr(
                  "Couldn't find your location. Try again, or type a starting place.",
                  "No se encontró tu ubicación. Inténtalo de nuevo o escribe un origen.",
                ),
          ),
        ),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: maxAgeMs },
    );
  });
}

export interface Planner {
  preferences: Preferences;
  changePreferences: (p: Preferences) => void;
  /** Total walking (minutes) the rider agreed to for this trip only; 0 is their usual limit. */
  farther: number;
  walkFarther: (minutes: number) => void;
  from: Endpoint;
  setFrom: (e: Endpoint) => void;
  to: Endpoint | null;
  setTo: (e: Endpoint | null) => void;
  picking: PickTarget | null;
  setPicking: (target: PickTarget | null) => void;
  state: PlanState;
  selected: number | null;
  setSelected: (i: number | null) => void;
  /** Start over from the current results. */
  refresh: () => void;
  /**
   * Keep the trip being followed. Looking again from where the rider is now would drop it as
   * soon as its first bus left.
   */
  hold: (on: boolean) => void;
  /** Look for changes now, without moving the list. */
  check: () => void;
  /** Fresh results differ from the list on screen; showNewer() switches to them. */
  newer: boolean;
  showNewer: () => void;
  /** Trips on screen that no longer work, by journeyKey. */
  lost: Record<string, Lost>;
  updating: boolean;
}

export function usePlanner(): Planner {
  // Keep a recent trip in the planner without applying it to the map on startup.
  const [initialTrip] = useState(savedTrip);
  const [from, setFrom] = useState<Endpoint>(initialTrip?.from ?? { kind: "me" });
  const [to, setTo] = useState<Endpoint | null>(initialTrip?.to ?? null);
  const [picking, setPicking] = useState<PickTarget | null>(null);
  const [state, setState] = useState<PlanState>({ status: "idle" });
  const [selected, setSelected] = useState<number | null>(null);
  const [preferences, change] = useState(() => ({
    ...defaults,
    ...load<Partial<Preferences>>("routing", {}),
  }));
  const [farther, walkFarther] = useState(initialTrip?.farther ?? 0);
  const active = useMemo(
    () =>
      farther
        ? { ...preferences, walk: Math.max(preferences.walk, farther), far: true }
        : preferences,
    [preferences, farther],
  );
  const [run, setRun] = useState(0);
  const [newer, setNewer] = useState(false);
  const [lost, setLost] = useState<Record<string, Lost>>({});
  const [updating, setUpdating] = useState(false);
  const actions = useRef({ check: () => {}, showNewer: () => {} });
  const held = useRef(false);
  // The places the list on screen is for, so changing how it's sorted doesn't blank it.
  const shownFor = useRef<string | null>(null);

  useEffect(() => {
    const restoring = run === 0 && from === initialTrip?.from && to === initialTrip.to;
    setSelected(null);
    if (!to || to.kind === "me") {
      save(SAVED_TRIP, null);
      shownFor.current = null;
      setNewer(false);
      setLost({});
      setUpdating(false);
      setState({ status: "idle" });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const places = JSON.stringify([from, to]);
    const keep = shownFor.current === places;
    setUpdating(keep);
    let previous: Plan | undefined;
    let waiting: { plan: Plan; start: Start } | undefined;
    let offline = false;
    let busy = false;
    function publish(plan: Plan, start: Start, savedAt?: number) {
      const old = previous;
      previous = plan;
      waiting = undefined;
      offline = savedAt !== undefined;
      shownFor.current = places;
      setNewer(false);
      setLost({});
      setState({ status: "done", plan, from: start, to: destination, savedAt });
      setSelected((index) => {
        if (old && index === null && old.options.length) return null;
        const chosen = index === null ? null : old?.options[index];
        if (chosen) {
          const next = plan.options.findIndex((o) => journeyKey(o) === journeyKey(chosen));
          if (next >= 0) return next;
        }
        if (restoring || !plan.options.length) return null;
        return Math.max(
          0,
          plan.options.findIndex((o) => journeyKey(o) === plan.best),
        );
      });
    }
    const destination = to;
    async function update() {
      if (cancelled || busy || (held.current && previous)) return;
      busy = true;
      try {
        let start: Start = from.kind === "me" ? { lat: 0, lon: 0 } : from;
        if (from.kind === "me") {
          if (!previous && !keep) setState({ status: "locating" });
          start = await locate();
        }
        if (cancelled) return;
        if (!previous && !keep) setState({ status: "loading" });
        const raw = await fetchPlan(start, destination, active, controller.signal);
        const plan = rank(raw, active);
        if (cancelled || (held.current && previous)) return;
        // The bus has moved since the last look.
        if (raw.bus) start = { ...start, lat: raw.bus.lat, lon: raw.bus.lon };
        const settled = previous && !offline ? settle(previous, plan) : null;
        if (settled?.changed) {
          previous = settled.plan;
          waiting = { plan, start };
          setState({ status: "done", plan: settled.plan, from: start, to: destination });
          setNewer(true);
          setLost(settled.lost);
        } else publish(plan, start);
        save(SAVED_TRIP, {
          from,
          to: destination,
          start,
          plan: raw,
          savedAt: Date.now(),
          farther,
        } satisfies SavedTrip);
      } catch (err) {
        if (cancelled || (held.current && previous)) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        // No signal: fall back to the last trip found for the same places.
        const saved = savedTrip();
        if (saved && sameEndpoint(saved.from, from) && sameEndpoint(saved.to, destination)) {
          const { start, savedAt } = saved;
          const plan = rank(withoutLive(saved.plan), active, Date.now());
          publish(plan, start, savedAt);
          return;
        }
        shownFor.current = null;
        setNewer(false);
        setLost({});
        setState({
          status: "error",
          message:
            err instanceof PlanError
              ? err.message
              : tr(
                  "Couldn't plan this trip. Check your connection and try again.",
                  "No se pudo calcular el viaje. Comprueba tu conexión e inténtalo de nuevo.",
                ),
        });
      } finally {
        busy = false;
        if (!cancelled) setUpdating(false);
      }
    }
    actions.current = {
      check: () => void update(),
      showNewer: () => {
        if (waiting) publish(waiting.plan, waiting.start);
      },
    };
    void update();
    const tick = () => {
      if (!document.hidden && previous) void update();
    };
    const timer = window.setInterval(tick, 30000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      cancelled = true;
      controller.abort();
    };
  }, [from, to, run, initialTrip, active]);

  return {
    preferences,
    changePreferences: (p) => {
      save("routing", p);
      walkFarther(0);
      change(p);
      setRun((n) => n + 1);
    },
    farther,
    walkFarther,
    from,
    // A longer walk is agreed to for one trip, not every trip after it.
    setFrom: (e) => {
      walkFarther(0);
      setFrom(e);
    },
    to,
    setTo: (e) => {
      walkFarther(0);
      setTo(e);
    },
    picking,
    setPicking,
    state,
    selected,
    setSelected,
    refresh: () => setRun((n) => n + 1),
    hold: (on) => {
      if (held.current === on) return;
      held.current = on;
      if (!on) actions.current.check();
    },
    check: () => actions.current.check(),
    newer,
    showNewer: () => actions.current.showNewer(),
    lost,
    updating,
  };
}

/** Look again when a bus of a trip on screen runs into trouble. */
export function useRecheck(
  planner: Planner,
  plan: DonePlan | null,
  snapshot: VehicleDelays | null,
) {
  const checked = useRef<string | null>(null);
  useEffect(() => {
    if (!snapshot || !plan || plan.savedAt || checked.current === snapshot.server_time) return;
    checked.current = snapshot.server_time;
    const affected = new Set(Object.values(snapshot.issues ?? {}).map((issue) => issue.trip_id));
    const stuck = new Set(Object.values(snapshot.not_moving ?? {}));
    const inTrouble = plan.plan.options.some((o) =>
      o.legs.some(
        (l) =>
          l.type === "bus" &&
          (affected.has(l.trip_id) || (stuck.has(l.trip_id) && !l.live.not_moving)),
      ),
    );
    if (inTrouble) planner.check();
  }, [snapshot, plan, planner]);
}
