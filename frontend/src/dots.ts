// The bus dots on the map. Each color also has its own shape: to many riders with color
// blindness, the green, orange and red look the same.

import { Canvas, canvas, type PathOptions, type RendererOptions } from "leaflet";

/** No shape means a plain round dot. */
export type DotShape = "diamond" | "square" | "ring";

/** Corners reach further than a circle's edge, so dots of the same size need a bigger radius. */
export const dotRadius = (radius: number, shape?: DotShape) =>
  shape === "diamond" || shape === "square" ? radius * 1.25 : radius;

declare module "leaflet" {
  interface PathOptions {
    /** For a bus dot: see DotShape. */
    shape?: "diamond" | "square" | "ring";
  }
}

// The parts of Leaflet's canvas used here, which its types leave out.
interface CanvasInside {
  _ctx: CanvasRenderingContext2D;
  _drawing: boolean;
  _fillStroke(ctx: CanvasRenderingContext2D, layer: DotInside): void;
}
interface DotInside {
  _point: { x: number; y: number };
  _radius: number;
  _empty(): boolean;
  options: PathOptions;
}
const plain = (Canvas.prototype as unknown as { _updateCircle(layer: DotInside): void })
  ._updateCircle;

const DotCanvas = Canvas.extend({
  _updateCircle(this: CanvasInside, layer: DotInside) {
    const { shape } = layer.options;
    if (shape !== "diamond" && shape !== "square") {
      plain.call(this, layer);
      if (shape !== "ring" || !this._drawing || layer._empty()) return;
      const { x, y } = layer._point;
      this._ctx.beginPath();
      this._ctx.arc(x, y, layer._radius * 0.42, 0, Math.PI * 2);
      this._ctx.fillStyle = "#fff";
      this._ctx.fill();
      return;
    }
    if (!this._drawing || layer._empty()) return;
    const { x, y } = layer._point;
    const r = layer._radius;
    const h = r * Math.SQRT1_2;
    const corners =
      shape === "diamond"
        ? [
            [x, y - r],
            [x + r, y],
            [x, y + r],
            [x - r, y],
          ]
        : [
            [x - h, y - h],
            [x + h, y - h],
            [x + h, y + h],
            [x - h, y + h],
          ];
    this._ctx.beginPath();
    corners.forEach(([cx, cy], i) => (i ? this._ctx.lineTo(cx, cy) : this._ctx.moveTo(cx, cy)));
    this._ctx.closePath();
    this._fillStroke(this._ctx, layer);
  },
}) as unknown as new (options?: RendererOptions) => ReturnType<typeof canvas>;

export const dotCanvas = (options?: RendererOptions) => new DotCanvas(options);
