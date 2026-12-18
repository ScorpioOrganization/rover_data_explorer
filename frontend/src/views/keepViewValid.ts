import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import { normalizeAlign } from "../model/viewSpec";
import { getViewType } from "./registry";

/**
 * The spec as a load leaves it: style an object, the type's keepStyleValid (style keys of fields no
 * longer on the view removed) and an align that fits its fields (normalizeAlign). A keepStyleValid
 * that throws on a style it cannot read leaves the view with an empty style.
 */
export function keepViewValid(spec: ViewSpec, ctx: SchemaContext | null): ViewSpec {
  // also in a file written by hand (R-M2-5)
  let kept: ViewSpec = { ...spec, style: spec.style ?? {} };
  if (ctx) {
    try {
      kept = getViewType(spec.kind)?.keepStyleValid?.(kept, ctx) ?? kept;
    } catch {
      kept = { ...kept, style: {} };
    }
  }
  return normalizeAlign(kept, ctx?.schema ?? null);
}
