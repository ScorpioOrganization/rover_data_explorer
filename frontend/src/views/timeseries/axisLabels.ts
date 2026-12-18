// The values ECharts labels on a value axis. The margin beside the plot is set before the chart is
// drawn (the renderer maps the mouse with it), so the labels are worked out here.

/** ECharts' default number of splits of a value axis. */
const SPLITS = 5;

/** The step ECharts rounds `raw` to: 1, 2, 3, 5 or 10 times a power of ten. */
function niceStep(raw: number): number {
  const base = 10 ** Math.floor(Math.log10(raw));
  const f = raw / base;
  const nice = f < 1.5 ? 1 : f < 2.5 ? 2 : f < 4 ? 3 : f < 7 ? 5 : 10;
  return nice * base;
}

/** The labelled values of an axis without fixed ends over data from `lo` to `hi`. */
export function axisLabels(lo: number, hi: number): number[] {
  let [a, b] = [lo, hi];
  if (a === b) {
    // ECharts widens a single value by half of it to each side, zero to 0..1
    const half = Math.abs(a) / 2;
    [a, b] = a === 0 ? [0, 1] : [a - half, b + half];
  }
  const step = niceStep((b - a) / SPLITS);
  const first = Math.floor(a / step);
  const last = Math.ceil(b / step);
  if (!Number.isFinite(step) || step <= 0 || !(last - first < 100)) return [lo, hi];
  const out: number[] = [];
  // 12 digits: without the noise of the multiplication (0.30000000000000004)
  for (let i = first; i <= last; i++) out.push(Number((i * step).toPrecision(12)));
  return out;
}
