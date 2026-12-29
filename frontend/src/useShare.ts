import { useCallback, useEffect, useRef, useState } from "react";

import type { PlanOption, RideLeg } from "./api";
import { onReturn } from "./onReturn";
import type { Progress } from "./share";
import { load, save } from "./storage";

const SAVED = "share";
// Checked every 5 seconds, so just under 20.
const PLACE_EVERY_MS = 19_000;
// A phone lying still may stop reporting its place; asking again gets a new one.
const QUIET_MS = 45_000;
const TIMEOUT_MS = 15_000;

/** What this phone remembers, so sharing can still be stopped after the page reloads. */
interface Saved {
  id: string;
  key: string;
  until: string;
  /** The rider turned their own location on. */
  locating: boolean;
  /** They asked to stop, and the server hasn't heard it yet. */
  stopping?: boolean;
  state: Now;
}

/** Where the rider is on the trip in the guide. */
export interface Now extends Progress {
  arrive_at: string;
  /** Which trip, so a new one isn't reported under an older link. */
  trip: string;
}

export interface NewShare {
  name: string | null;
  destination: { name: string | null; lat: number; lon: number } | null;
  rides: { trip_id: string; board: number; alight: number; board_at: string; alight_at: string }[];
  arrive_at: string;
}

type NewShareTrip = Pick<NewShare, "arrive_at" | "rides">;

/** The trip as the server needs it, or null when its stops can't be pointed to exactly. */
export function shareable(trip: PlanOption, rides: RideLeg[]): NewShareTrip | null {
  const known = rides.flatMap(({ trip_id, board, alight }) =>
    board.sequence == null || alight.sequence == null
      ? []
      : {
          trip_id,
          board: board.sequence,
          alight: alight.sequence,
          board_at: board.at,
          alight_at: alight.at,
        },
  );
  return rides.length > 0 && known.length === rides.length
    ? { arrive_at: trip.arrive_at, rides: known }
    : null;
}

/** The server won't share this trip, so trying again won't help. */
export class CannotShare extends Error {}

export interface Share {
  /** The link to send; null when nothing is shared. */
  link: string | null;
  /** The trip being shared. */
  trip: string | null;
  locating: boolean;
  stopping: boolean;
  start: (ride: NewShare, locating: boolean) => Promise<void>;
  /** Resolves to false when the phone won't give its location. */
  setLocating: (on: boolean) => Promise<boolean>;
  stop: () => void;
  /** The trip is over: leave the link to say so and end by itself. */
  forget: () => void;
}

/** POSTs, so neither the link's id nor its secret ends up in a server's log. */
function post(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

const place = (maximumAge: number) =>
  new Promise<GeolocationPosition>((resolve, reject) =>
    "geolocation" in navigator
      ? navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          maximumAge,
          timeout: TIMEOUT_MS,
        })
      : reject(new Error("no geolocation")),
  );

/** Keeps a shared ride up to date. `now` is where the rider is on the trip, while it's known. */
export function useShare(now: Now | null): Share {
  const [saved, setSaved] = useState<Saved | null>(() => {
    const old = load<Saved | null>(SAVED, null);
    return old && Date.parse(old.until) > Date.now() ? old : null;
  });
  const current = useRef(saved);
  const put = useCallback((next: Saved | null) => {
    current.current = next;
    save(SAVED, next);
    setSaved(next);
  }, []);
  const latest = useRef(now);
  latest.current = now;

  // One message at a time, so an older one can't land after a newer one.
  const busy = useRef(false);
  const waiting = useRef(false);
  const placed = useRef(0);
  const fix = useRef<GeolocationPosition | null>(null);
  const sync = useCallback(async () => {
    if (busy.current) {
      waiting.current = true;
      return;
    }
    busy.current = true;
    try {
      do {
        const share = current.current;
        waiting.current = false;
        if (!share) return;
        const { id, key } = share;
        let response: Response;
        if (share.stopping) response = await post("/api/shares/stop", { id, key });
        else {
          const { state, locating } = share;
          const at = fix.current;
          const location = locating &&
            !document.hidden &&
            at && {
              lat: at.coords.latitude,
              lon: at.coords.longitude,
              accuracy: Math.min(at.coords.accuracy, 100_000),
              // Its real age, so an old place is never passed off as where they are now.
              age_s: Math.min(3600, Math.max(0, (Date.now() - at.timestamp) / 1000)),
            };
          placed.current = Date.now();
          response = await post("/api/shares/update", {
            id,
            key,
            state,
            locating,
            location: location || null,
          });
          if (response.ok) {
            sent.current = signature(share);
            // The rider closed the trip before this got through.
            if (state.phase === "arrived" && !latest.current) put(null);
          }
        }
        if (current.current?.id !== id) continue;
        // Gone from the server: stopped, or it ended by itself.
        if (response.status === 404 || (share.stopping && response.ok)) put(null);
      } while (waiting.current);
    } catch {
      // No signal. The timer below tries again.
    } finally {
      busy.current = false;
    }
  }, [put]);

  const signature = (s: Saved) => `${s.id}|${s.state.ride}|${s.state.phase}|${s.locating}`;
  const sent = useRef(saved ? signature(saved) : "");

  const step = now && `${now.trip}|${now.ride}|${now.phase}`;
  useEffect(() => {
    const share = current.current;
    if (!share || share.stopping || !latest.current) return;
    const state = latest.current;
    if (share.state.trip !== state.trip) return;
    if (share.state.ride === state.ride && share.state.phase === state.phase) return;
    put({ ...share, state, locating: share.locating && state.phase !== "arrived" });
    sync();
  }, [step, put, sync]);

  const active = !!saved;
  useEffect(() => {
    if (!active) return;
    return onReturn(() => {
      const share = current.current;
      if (!share) return;
      if (Date.parse(share.until) < Date.now()) return put(null);
      const due =
        share.locating && !document.hidden && Date.now() - placed.current >= PLACE_EVERY_MS;
      if (due || share.stopping || signature(share) !== sent.current) sync();
    });
  }, [active, put, sync]);

  // Watched only while it's shared and on screen. Asking for one position at a time can hang while
  // the trip guide is watching too.
  const locating = !!saved?.locating && !saved.stopping;
  useEffect(() => {
    if (!locating || !("geolocation" in navigator)) return;
    let id: number | null = null;
    let started = 0;
    const stop = () => {
      if (id !== null) navigator.geolocation.clearWatch(id);
      id = null;
    };
    const start = () => {
      stop();
      started = Date.now();
      id = navigator.geolocation.watchPosition(
        (found) => {
          const first = !fix.current;
          fix.current = found;
          if (first) sync();
        },
        () => {},
        { enableHighAccuracy: true, maximumAge: 5_000 },
      );
    };
    const seen = () => {
      // Back after a while: the last place is no longer where they are.
      fix.current = null;
      if (document.hidden) stop();
      else start();
    };
    seen();
    document.addEventListener("visibilitychange", seen);
    const timer = window.setInterval(() => {
      const quiet = Date.now() - Math.max(started, fix.current?.timestamp ?? 0) > QUIET_MS;
      if (!document.hidden && quiet) start();
    }, 5000);
    return () => {
      stop();
      fix.current = null;
      document.removeEventListener("visibilitychange", seen);
      window.clearInterval(timer);
    };
  }, [locating, sync]);

  return {
    link: saved && !saved.stopping ? `${window.location.origin}/ride#${saved.id}` : null,
    trip: saved?.state.trip ?? null,
    locating,
    stopping: !!saved?.stopping,
    start: async (ride, locating) => {
      const state = latest.current;
      if (!state) throw new Error("no trip to share");
      const response = await post("/api/shares", { ...ride, state });
      if (response.status === 404 || response.status === 422) throw new CannotShare();
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const made = (await response.json()) as Pick<Saved, "id" | "key" | "until">;
      const share = { ...made, locating, state };
      sent.current = signature({ ...share, locating: false });
      put(share);
      if (locating) sync();
    },
    setLocating: async (on) => {
      if (on)
        try {
          // Any place will do: this only asks for permission.
          await place(Infinity);
        } catch {
          return false;
        }
      const share = current.current;
      if (share && !share.stopping) {
        put({ ...share, locating: on });
        sync();
      }
      return true;
    },
    stop: () => {
      const share = current.current;
      if (!share) return;
      put({ ...share, stopping: true, locating: false });
      sync();
    },
    forget: () => {
      const share = current.current;
      // Not told yet that the rider arrived: keep trying in the background.
      if (share && signature(share) === sent.current) put(null);
    },
  };
}
