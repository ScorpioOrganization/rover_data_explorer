// The free form style of a view of kind "summary" (ViewSpec.style), documented in style.md.
import type { ViewSpec } from "../../model/generated/ViewSpec";

export interface SummaryStyle {
  /** Tiles per row; missing: as many as fit. */
  columns?: number;
}

/** More tiles per row than this leave no room for their text. */
const MAX_COLUMNS = 12;

export const validColumns = (n: unknown): n is number =>
  Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_COLUMNS;

/** The style of a spec with only well typed keys (null reads as {}). */
export function readStyle(style: ViewSpec["style"] | null | undefined): SummaryStyle {
  const columns = (style as { columns?: unknown } | null | undefined)?.columns;
  return validColumns(columns) ? { columns } : {};
}
