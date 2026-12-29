import { useEffect, useRef } from "react";

/** Escape leaves whatever the rider is doing. */
export function useEscape(leave: () => void) {
  const latest = useRef(leave);
  latest.current = leave;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const field = e.target instanceof HTMLElement && e.target.closest("input, select, textarea");
      // The first press leaves a box being typed in; the next one resets.
      if (field) (field as HTMLElement).blur();
      else latest.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
