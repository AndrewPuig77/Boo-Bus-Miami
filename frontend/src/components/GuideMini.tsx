import { useEffect, useRef, type Dispatch, type PointerEvent, type SetStateAction } from "react";

import { tr } from "../language";
import { Caution } from "./Caution";

const EDGE = 8;
// A finger wobbles a little on a tap.
const DRAG_PX = 8;
// Longer than the browser takes to turn a tap into a click.
const CLICK_MS = 350;

export interface Moved {
  x: number;
  y: number;
}

/** The nearest place on the map for the box. It starts at the lowest, just above the panel. */
function inside(box: DOMRect, map: DOMRect, lowest: number): Moved {
  const right = map.right - EDGE - box.width;
  return {
    x: Math.max(map.left + EDGE, Math.min(right, box.left)),
    y: Math.max(map.top + EDGE, Math.min(lowest - box.height, box.top)),
  };
}

/** The trip guide put away: a small box to drag anywhere on the map, or tap to open. */
export function GuideMini({
  time,
  text,
  color,
  warning,
  moved,
  onMove,
  onOpen,
}: {
  time?: string;
  text: string;
  color: string;
  warning: boolean;
  /** How far it was dragged from where it starts, in pixels. */
  moved: Moved;
  onMove: Dispatch<SetStateAction<Moved>>;
  onOpen: () => void;
}) {
  const drag = useRef<{
    x: number;
    y: number;
    box: DOMRect;
    map: DOMRect;
    lowest: number;
    on: boolean;
  } | null>(null);
  const dragged = useRef(false);
  const from = useRef(moved);
  const tapped = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(tapped.current), []);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const box = button.current;
    const spot = box?.closest(".guide-spot");
    const map = spot?.parentElement;
    if (!box || !spot || !map) return;
    // Turning the phone, or longer words, could leave part of it off the screen.
    const observer = new ResizeObserver(() => {
      if (drag.current) return;
      const at = box.getBoundingClientRect();
      const fits = inside(at, map.getBoundingClientRect(), spot.getBoundingClientRect().bottom);
      const dx = fits.x - at.left,
        dy = fits.y - at.top;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) onMove((m) => ({ x: m.x + dx, y: m.y + dy }));
    });
    observer.observe(box);
    observer.observe(map);
    return () => observer.disconnect();
  }, [onMove]);

  const down = (e: PointerEvent<HTMLButtonElement>) => {
    dragged.current = false;
    window.clearTimeout(tapped.current);
    const spot = e.currentTarget.closest(".guide-spot");
    const map = spot?.parentElement;
    if (!spot || !map || !e.isPrimary || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    from.current = moved;
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      box: e.currentTarget.getBoundingClientRect(),
      map: map.getBoundingClientRect(),
      lowest: spot.getBoundingClientRect().bottom,
      on: false,
    };
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || !e.isPrimary) return;
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    if (!d.on && Math.hypot(dx, dy) < DRAG_PX) return;
    d.on = dragged.current = true;
    const { box, map, lowest } = d;
    const to = inside(new DOMRect(box.x + dx, box.y + dy, box.width, box.height), map, lowest);
    onMove({ x: from.current.x + to.x - box.left, y: from.current.y + to.y - box.top });
  };
  const up = () => {
    // Browsers skip the click of a tap made right after a drag. Opening at once instead would
    // let the click land on a button of the opened guide.
    if (drag.current && !dragged.current) tapped.current = window.setTimeout(onOpen, CLICK_MS);
    drag.current = null;
  };

  return (
    <button
      ref={button}
      type="button"
      className={`guide-mini ${warning ? "guide-mini--warning" : ""}`}
      style={{ transform: `translate(${moved.x}px, ${moved.y}px)`, borderLeftColor: color }}
      aria-label={`${tr("Open trip guide", "Abrir la guía")}: ${[time, text].filter(Boolean).join(", ")}${
        warning ? `, ${tr("there's a problem", "hay un problema")}` : ""
      }`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => (drag.current = null)}
      onClick={() => {
        if (!dragged.current) onOpen();
        dragged.current = false;
      }}
    >
      {warning && <Caution />}
      <span>
        {time && <strong>{time}</strong>}
        <span>{text}</span>
      </span>
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
        <path d="M6 15l6-6 6 6" fill="none" stroke="currentColor" strokeWidth="2.6" />
      </svg>
    </button>
  );
}
