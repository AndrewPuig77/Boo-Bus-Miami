import { useEffect, useState } from "react";

import type { Vehicle, VehicleMessage } from "./api";
import { onReturn } from "./onReturn";

export type Connection = "connecting" | "live" | "updating" | "reconnecting";

interface LiveVehicles {
  vehicles: Map<string, Vehicle>;
  connection: Connection;
  /** Server clock minus browser clock, in ms. Add to Date.now() for server time. */
  clockOffsetMs: number;
  /** When the newest positions received were fetched, in server time. */
  fetchedAt: number | null;
}

const MAX_RETRY_MS = 30_000;
// Updates come about every 15 seconds. A connection this quiet may have died unnoticed.
const QUIET_MS = 60_000;
const OLD_AFTER_MS = 120_000; // by now the buses on screen are too old to call live
const GIVE_UP_MS = 10_000; // how long a new connection gets to deliver
const OPEN_MS = 15_000; // and how long one gets to open at all
// Updates only carry buses that moved, so buses that go quiet are dropped here.
const FORGET_AFTER_MS = 30 * 60_000;

function socketUrl(): string {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${location.host}/ws/vehicles`;
}

/** Keeps the newest position of every bus, from a snapshot plus streamed updates. */
export function useLiveVehicles(): LiveVehicles {
  const [state, setState] = useState<LiveVehicles>({
    vehicles: new Map(),
    connection: "connecting",
    clockOffsetMs: 0,
    fetchedAt: null,
  });

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retryMs = 1000;
    let retryTimer: number | undefined;
    let heard = Date.now();
    let tried = 0;

    const drop = () => {
      window.clearTimeout(retryTimer);
      if (!ws) return;
      ws.onopen = ws.onmessage = ws.onclose = null;
      ws.close();
    };
    const connect = () => {
      drop();
      tried = Date.now();
      ws = new WebSocket(socketUrl());
      ws.onopen = () => {
        retryMs = 1000;
      };
      ws.onmessage = (event) => {
        heard = Date.now();
        const msg = JSON.parse(event.data as string) as VehicleMessage;
        const offset = Date.parse(msg.server_time) - Date.now();
        setState((prev) => {
          const next =
            msg.type === "snapshot" ? new Map<string, Vehicle>() : new Map(prev.vehicles);
          for (const v of msg.vehicles) {
            const old = next.get(v.vehicle_id);
            if (!old || Date.parse(v.gps_ts) >= Date.parse(old.gps_ts)) next.set(v.vehicle_id, v);
          }
          const cutoff = Date.now() + offset - FORGET_AFTER_MS;
          for (const [id, v] of next) if (Date.parse(v.gps_ts) < cutoff) next.delete(id);
          return {
            vehicles: next,
            connection: "live",
            clockOffsetMs: offset,
            fetchedAt: msg.fetched_at ? Date.parse(msg.fetched_at) : prev.fetchedAt,
          };
        });
      };
      ws.onclose = () => {
        setState((prev) => ({ ...prev, connection: "reconnecting" }));
        retryTimer = window.setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
      };
    };

    connect();
    const stop = onReturn(() => {
      const now = Date.now();
      if (now - heard > OLD_AFTER_MS)
        setState((prev) =>
          prev.connection === "live" ? { ...prev, connection: "updating" } : prev,
        );
      const stuck = ws?.readyState === WebSocket.CONNECTING && now - tried > OPEN_MS;
      if (stuck || (now - heard > QUIET_MS && now - tried > Math.max(GIVE_UP_MS, retryMs)))
        connect();
    });
    return () => {
      stop();
      drop();
    };
  }, []);

  return state;
}

/** Re-renders every `intervalMs` so ages keep counting up between updates. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}
