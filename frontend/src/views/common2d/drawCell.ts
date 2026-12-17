// Cells as rectangles of a custom series.
import type { CustomSeriesOption } from "echarts/charts";

export type RenderItem = NonNullable<CustomSeriesOption["renderItem"]>;

/** A row [x0, x1, y0, y1, ...] as a rectangle of its size on the axes. */
export const drawCell: RenderItem = (_params, api) => {
  const a = api.coord([api.value(0), api.value(2)]) as [number, number];
  const b = api.coord([api.value(1), api.value(3)]) as [number, number];
  return {
    type: "rect",
    shape: {
      x: Math.min(a[0], b[0]),
      y: Math.min(a[1], b[1]),
      width: Math.abs(b[0] - a[0]),
      height: Math.abs(b[1] - a[1]),
    },
    style: { fill: api.visual("color") },
  };
};
