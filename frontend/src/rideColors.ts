// Each ride in a trip gets a color of its own, so it's clear on the map where one ends.

import type { PlanOption, RideLeg } from "./api";

const SPARE = ["7c3aed", "0f766e", "be123c", "a16207", "334155"];
const UNKNOWN = "334155";
const ALIKE = 150;

const rgb = (hex: string) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** How different two colors look, 0 to about 765 ("redmean", close enough to the eye). */
export function colorGap(a: string, b: string): number {
  const [x, y] = [rgb(a), rgb(b)];
  const red = (x[0] + y[0]) / 2;
  const [r, g, bl] = x.map((v, i) => (v - y[i]) ** 2);
  return Math.sqrt((2 + red / 256) * r + 4 * g + (2 + (255 - red) / 256) * bl);
}

/** Route 11 and Metrorail are both orange: the later of two lookalikes takes a spare color. */
export function distinctColors(option: PlanOption): PlanOption {
  const used: string[] = [];
  const legs = option.legs.map((leg) => {
    if (leg.type !== "bus") return leg;
    const own = leg.route.color ?? UNKNOWN;
    const apart = (c: string) => used.every((u) => colorGap(u, c) >= ALIKE);
    const color = apart(own) ? own : (SPARE.find(apart) ?? own);
    used.push(color);
    return color === leg.route.color
      ? leg
      : ({ ...leg, route: { ...leg.route, color } } as RideLeg);
  });
  return { ...option, legs };
}

/** Pale yellow and the like vanish on a light map without a dark edge. */
export function isPale(hex: string): boolean {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) < 1.6;
}
