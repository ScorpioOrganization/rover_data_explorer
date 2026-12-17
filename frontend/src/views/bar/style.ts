// The free form style of a view of kind "bar" (ViewSpec.style), documented in style.md.
import type { ViewSpec } from "../../model/generated/ViewSpec";

export interface BarStyle {
  /** Series on top of each other; default false: side by side. */
  stack?: boolean;
}

/** The style of a spec with only well typed keys (null reads as {}). */
export function readStyle(style: ViewSpec["style"] | null | undefined): BarStyle {
  const stack = (style as { stack?: unknown } | null | undefined)?.stack;
  return typeof stack === "boolean" ? { stack } : {};
}
