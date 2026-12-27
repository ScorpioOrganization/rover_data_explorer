// The smallest size a view panel is drawn at, and what follows from it for a row of a template
// (docs/ui/README.md "Workspace").

/**
 * Narrowest width in px a template lays a view out at: below it axes and legends cover the plot.
 * Not forced on the docking area, where it would make hand made splits scroll sideways.
 */
export const MIN_GROUP_WIDTH = 360;

/** Lowest group of the docking area in px, its tab bar and the view header included. */
export const MIN_GROUP_HEIGHT = 320;

let dockWidth = Number.POSITIVE_INFINITY;

/** The docking area tells its visible width here; 0 (hidden or unmeasured) is ignored. */
export function reportDockWidth(px: number): void {
  if (px > 0) dockWidth = px;
}

/** How many views fit side by side, at least one; not limited before a width is known. */
export function maxPerRow(): number {
  return Math.max(1, Math.floor(dockWidth / MIN_GROUP_WIDTH));
}
