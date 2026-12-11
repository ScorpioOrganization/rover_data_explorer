// Axis and scale helpers of the 2D views.

const NICE = [1, 2, 5, 10];

// Removes the floating point noise of 5 * 10^-2 style products (0.05 and not 0.05000000000000001).
const clean = (x: number): number => Number(x.toPrecision(12));

/**
 * The smallest 1, 2 or 5 times 10^k that is at least `raw`. A `raw` that is no positive finite
 * number gives 1.
 */
export function niceWidth(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const base = 10 ** Math.floor(Math.log10(raw));
  for (const m of NICE) {
    const w = clean(m * base);
    if (w >= raw) return w;
  }
  return clean(10 * base);
}

export interface Bounds {
  x: [number, number];
  y: [number, number];
}

/**
 * Pads `b` by `padFrac` (default 0.05) of its larger span on every side, then widens the axis
 * that needs it so one pixel is the same number of metres on both axes. The centre stays. A point
 * (both spans 0) becomes a span of 1 m. A box without size gives the padded bounds. Bounds that
 * are not finite (no data yet, [Infinity, -Infinity]) give a 1 m box around the origin.
 */
export function equalScaleRanges(
  b: Bounds,
  widthPx: number,
  heightPx: number,
  padFrac = 0.05,
): Bounds {
  if (![...b.x, ...b.y].every(Number.isFinite)) return { x: [-0.5, 0.5], y: [-0.5, 0.5] };
  const larger = Math.max(b.x[1] - b.x[0], b.y[1] - b.y[0]);
  const pad = larger * padFrac;
  let [x0, x1] = [b.x[0] - pad, b.x[1] + pad];
  let [y0, y1] = [b.y[0] - pad, b.y[1] + pad];
  if (x1 - x0 <= 0 && y1 - y0 <= 0) {
    [x0, x1] = [x0 - 0.5, x1 + 0.5];
    [y0, y1] = [y0 - 0.5, y1 + 0.5];
  }
  if (!(widthPx > 0 && heightPx > 0)) return { x: [x0, x1], y: [y0, y1] };
  const sx = x1 - x0;
  const sy = y1 - y0;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  if (sx / widthPx >= sy / heightPx) {
    const half = (sx * heightPx) / widthPx / 2;
    return { x: [x0, x1], y: [cy - half, cy + half] };
  }
  const half = (sy * widthPx) / heightPx / 2;
  return { x: [cx - half, cx + half], y: [y0, y1] };
}

/**
 * The scale bar: the largest 1, 2 or 5 times 10^k metres that is at most `maxPx` (default 120)
 * wide, and its width in pixels. A scale that is no positive finite number gives an empty bar.
 */
export function scaleBar(metresPerPixel: number, maxPx = 120): { metres: number; px: number } {
  if (!Number.isFinite(metresPerPixel) || metresPerPixel <= 0 || !(maxPx > 0)) {
    return { metres: 0, px: 0 };
  }
  const maxMetres = metresPerPixel * maxPx;
  const base = 10 ** Math.floor(Math.log10(maxMetres));
  let metres = base;
  for (const m of [5, 2, 1]) {
    const w = clean(m * base);
    if (w <= maxMetres) {
      metres = w;
      break;
    }
  }
  return { metres, px: metres / metresPerPixel };
}
