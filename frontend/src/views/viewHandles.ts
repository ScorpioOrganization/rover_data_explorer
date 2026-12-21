// Renderers that can draw their view as an image register a handle here, so exporters (the
// inspector, the header Export menu) can reach the live chart by view id.
import { useEffect } from "react";

/** The view shows a message instead of a chart, so there is nothing to draw an image of. */
export class NothingDrawnError extends Error {
  constructor() {
    super("the view shows no chart");
  }
}

/** Both reject with NothingDrawnError while the view shows no chart. */
export interface ViewHandle {
  toPng(): Promise<Blob>;
  toSvg(): Promise<Blob>;
}

const handles = new Map<string, ViewHandle>();
const widths = new Map<string, number>();

/** Registers `h` for the view while the calling component is mounted; null registers nothing. */
export function useRegisterViewHandle(viewId: string, h: ViewHandle | null): void {
  useEffect(() => {
    if (!h) return;
    handles.set(viewId, h);
    return () => {
      if (handles.get(viewId) === h) handles.delete(viewId);
    };
  }, [viewId, h]);
}

export function getViewHandle(viewId: string): ViewHandle | undefined {
  return handles.get(viewId);
}

/** Width of the view used when the view is not shown. */
export const DEFAULT_VIEW_WIDTH = 800;

/** The view frame reports the width of its body (CSS pixels) for the exports. */
export function reportViewWidth(viewId: string, width: number): void {
  widths.set(viewId, width);
}

/** The last width reported for the view, else DEFAULT_VIEW_WIDTH. */
export function viewWidth(viewId: string): number {
  return widths.get(viewId) ?? DEFAULT_VIEW_WIDTH;
}

const failed = new Map<string, string[]>();

/** The view frame reports the conditions its result was made without, for the exports. */
export function reportFailedConditions(viewId: string, ids: string[]): void {
  failed.set(viewId, ids);
}

/** The conditions last reported as failed for the view. */
export function failedConditions(viewId: string): string[] {
  return failed.get(viewId) ?? [];
}

/** Forgets what the frame of a view reported (its width and failed conditions): it was removed. */
export function forgetView(viewId: string): void {
  widths.delete(viewId);
  failed.delete(viewId);
}
