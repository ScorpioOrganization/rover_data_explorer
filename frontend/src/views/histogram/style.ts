// The free form style of a view of kind "histogram" (ViewSpec.style), documented in style.md.
import type { ViewSpec } from "../../model/generated/ViewSpec";

export interface HistogramStyle {
  /** Percent of all samples shown; default false: the number of samples. */
  normalize?: boolean;
}

/** The style of a spec with only well typed keys (null reads as {}). */
export function readStyle(style: ViewSpec["style"] | null | undefined): HistogramStyle {
  const normalize = (style as { normalize?: unknown } | null | undefined)?.normalize;
  return typeof normalize === "boolean" ? { normalize } : {};
}
