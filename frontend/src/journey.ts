// Following a rider's own trip: how many stops are left, and tags for its key places.
import type { Arrow, Px } from "./arrows";

/**
 * Stops left before getting off, counting the one to get off at: 1 means the next stop.
 * `heading` is the stop the bus is at or going to; it's newer than the plan, so it wins.
 */
export function stopsLeft(
  ahead: { sequence: number; stop_id: string }[],
  off: { stop_id: string; sequence?: number },
  heading: string | null | undefined,
): number | null {
  const at = ahead.findIndex((s) =>
    off.sequence == null ? s.stop_id === off.stop_id : s.sequence === off.sequence,
  );
  if (at < 0) return null;
  const now = ahead.findIndex((s) => s.stop_id === heading);
  // Past the stop, or a loop's other visit: trust the plan.
  return now > at || now < 0 ? at + 1 : at - now + 1;
}

export interface Tag {
  at: Px;
  text: string;
}
export interface Box extends Px {
  width: number;
  height: number;
}
const TAG_HEIGHT = 28;
const GAP = 14;
const hits = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** A spot beside each place where its tag covers nothing else; null when there's no room. */
export function placeTags(tags: Tag[], taken: Box[], view: Box): (Box | null)[] {
  const used = [...taken];
  return tags.map(({ at, text }) => {
    const width = Math.round(text.length * 8 + 22),
      height = TAG_HEIGHT;
    const spots = [
      { x: at.x + GAP, y: at.y - height / 2 },
      { x: at.x - GAP - width, y: at.y - height / 2 },
      { x: at.x - width / 2, y: at.y + GAP },
      { x: at.x - width / 2, y: at.y - GAP - height },
      { x: at.x + GAP, y: at.y + GAP },
      { x: at.x - GAP - width, y: at.y + GAP },
      { x: at.x + GAP, y: at.y - GAP - height },
      { x: at.x - GAP - width, y: at.y - GAP - height },
    ].map((s) => ({ ...s, width, height }));
    const inside = (b: Box) =>
      b.x >= view.x &&
      b.y >= view.y &&
      b.x + b.width <= view.x + view.width &&
      b.y + b.height <= view.y + view.height;
    const spot = spots.find((b) => inside(b) && !used.some((u) => hits(b, u))) ?? null;
    if (spot) used.push(spot);
    return spot;
  });
}

export const around = (p: Px | Arrow, size: number): Box => ({
  x: p.x - size / 2,
  y: p.y - size / 2,
  width: size,
  height: size,
});
