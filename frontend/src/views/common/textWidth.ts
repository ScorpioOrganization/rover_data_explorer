// The drawn width of chart text, for margins and for labels that must fit. Measured with the same
// canvas metrics ECharts uses, in its default font.

/** Average width of a character per px of font size, where there is no canvas to measure with. */
const CHAR_PER_PX = 6.5 / 11;
/** Measured texts kept; the store is emptied when it is full. */
const MAX_KEPT = 5000;

/** The measuring context; null without a canvas, undefined before the first use. */
let context: CanvasRenderingContext2D | null | undefined;
const widths = new Map<string, number>();

/** Width of `text` in CSS pixels at a font size of `px`. */
export function textWidth(text: string, px: number): number {
  if (context === undefined) context = document.createElement("canvas").getContext("2d") ?? null;
  if (!context) return text.length * px * CHAR_PER_PX;
  const key = `${px}|${text}`;
  const known = widths.get(key);
  if (known !== undefined) return known;
  context.font = `${px}px sans-serif`;
  const { width } = context.measureText(text);
  if (widths.size >= MAX_KEPT) widths.clear();
  widths.set(key, width);
  return width;
}

/** Forgets the measured texts and the canvas (tests replace the canvas). */
export function forgetTextWidths(): void {
  context = undefined;
  widths.clear();
}
