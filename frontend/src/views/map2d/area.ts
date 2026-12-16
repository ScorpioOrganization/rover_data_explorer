// An area of the map as a condition.
import type { Condition } from "../../model/generated/Condition";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { newId } from "../../model/ids";
import type { Bounds } from "../common2d";

/** Highlights the time the X and Y of the view are inside `range` (its ends in any order). */
export function areaCondition(spec: ViewSpec, range: Bounds): Condition {
  return {
    id: newId(),
    expr: {
      type: "in_area",
      x: spec.encodings.x?.field ?? "",
      y: spec.encodings.y[0]?.field ?? "",
      x0: Math.min(...range.x),
      x1: Math.max(...range.x),
      y0: Math.min(...range.y),
      y1: Math.max(...range.y),
    },
    min_duration_s: null,
    mode: "highlight",
    enabled: true,
  };
}
