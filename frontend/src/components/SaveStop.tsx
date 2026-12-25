import { useEffect, useState } from "react";

import type { Stop } from "../api";
import { tr } from "../language";
import { load, save } from "../storage";

export type Station = Pick<Stop, "stop_id" | "name">;
const readStops = () => load<Station[]>("savedStops", []);

export function useStops() {
  const [stops, update] = useState(readStops);
  useEffect(() => {
    const sync = () => update(readStops());
    window.addEventListener("savedStops", sync);
    return () => window.removeEventListener("savedStops", sync);
  }, []);
  return stops;
}

export function SaveStop({ stop }: { stop: Station }) {
  const stops = useStops();
  const active = stops.some((s) => s.stop_id === stop.stop_id);
  return (
    <button
      className="link-button"
      aria-pressed={active}
      onClick={() => {
        save(
          "savedStops",
          active
            ? stops.filter((s) => s.stop_id !== stop.stop_id)
            : [...stops, { stop_id: stop.stop_id, name: stop.name }],
        );
        window.dispatchEvent(new Event("savedStops"));
      }}
    >
      {active ? tr("★ Remove stop", "★ Quitar parada") : tr("☆ Save stop", "☆ Guardar parada")}
    </button>
  );
}
