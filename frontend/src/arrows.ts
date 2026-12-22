// Lines on the map: direction arrows, in screen pixels, and where a moving bus joins its route.

export interface Px {
  x: number;
  y: number;
}
export interface Arrow extends Px {
  /** Degrees clockwise from pointing right. */
  angle: number;
}

/** Arrows every `every` pixels along a line, or one halfway along a short one. */
export function arrowsAlong(line: Px[], every: number, shortest = 24): Arrow[] {
  const steps = line.slice(1).map((b, i) => Math.hypot(b.x - line[i].x, b.y - line[i].y));
  const length = steps.reduce((sum, s) => sum + s, 0);
  if (length < shortest) return [];
  const count = Math.max(1, Math.floor(length / every));
  const arrows: Arrow[] = [];
  let passed = 0;
  steps.forEach((step, i) => {
    const a = line[i],
      b = line[i + 1];
    // Evenly spaced, starting half a gap in, so none sits on an end.
    while (arrows.length < count && passed + step >= ((arrows.length + 0.5) * length) / count) {
      const share = step ? (((arrows.length + 0.5) * length) / count - passed) / step : 0;
      arrows.push({
        x: a.x + share * (b.x - a.x),
        y: a.y + share * (b.y - a.y),
        angle: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
      });
    }
    passed += step;
  });
  return arrows;
}

/** One arrow for changing rides. When the stops nearly touch, it sits just above them. */
export function changeArrow(line: Px[]): Arrow | null {
  const a = line[0],
    b = line[line.length - 1];
  const gap = Math.hypot(b.x - a.x, b.y - a.y);
  if (gap < 3) return null;
  if (gap >= 48) return arrowsAlong(line, Infinity)[0] ?? null;
  // Sideways from the direction of travel, on whichever side is up.
  let x = (b.y - a.y) / gap,
    y = -(b.x - a.x) / gap;
  if (y > 0) [x, y] = [-x, -y];
  return {
    x: (a.x + b.x) / 2 + 20 * x,
    y: (a.y + b.y) / 2 + 20 * y,
    angle: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
  };
}

/** The rest of a [lat, lon] line from the point on it closest to `at`. */
export function lineFrom(line: [number, number][], at: [number, number]): [number, number][] {
  const narrow = Math.cos((at[0] * Math.PI) / 180);
  let best = { off: Infinity, next: 1, point: line[0] };
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const dy = b[0] - a[0],
      dx = (b[1] - a[1]) * narrow;
    const along = ((at[0] - a[0]) * dy + (at[1] - a[1]) * narrow * dx) / (dx * dx + dy * dy || 1);
    const t = Math.max(0, Math.min(1, along));
    const point: [number, number] = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
    const off = Math.hypot(point[0] - at[0], (point[1] - at[1]) * narrow);
    if (off < best.off) best = { off, next: i, point };
  }
  return [at, best.point, ...line.slice(best.next)];
}
