// The free form style of a view of kind "summary" (ViewSpec.style), documented in style.md.
import type { ViewSpec } from "../../model/generated/ViewSpec";

export interface SummaryStyle {
  /** Tiles per row; missing: as many as fit. */
  columns?: number;
}

export const validColumns = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;

/** The style of a spec with only well typed keys (null reads as {}). */
export function readStyle(style: ViewSpec["style"] | null | undefined): SummaryStyle {
  const columns = (style as { columns?: unknown } | null | undefined)?.columns;
  return validColumns(columns) ? { columns } : {};
}
