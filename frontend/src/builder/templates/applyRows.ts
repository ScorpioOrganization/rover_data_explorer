// The dockview layout of a template: its rows of views.
import type { SerializedDockview } from "dockview-react";

/**
 * Size of the layout. Only the proportions count: dockview scales a loaded layout to the size of
 * the docking area.
 */
const SIZE = 1000;

/** `row` in pieces of at most `n`; none for an empty row. */
function wrap(row: string[], n: number): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < row.length; i += n) out.push(row.slice(i, i + n));
  return out;
}

/**
 * A serialized dockview layout (as DockingArea writes it with api.toJSON()): the rows below each
 * other with equal heights, the views of a row side by side with equal widths, each in a group of
 * its own. A view that `tabs` names another view of the rows for is a tab behind that view instead.
 * A row with more than `perRow` views side by side wraps into several rows. Null without views.
 */
export function applyRows(
  rows: string[][],
  titles: Record<string, string>,
  tabs: Record<string, string> = {},
  perRow: number = Number.POSITIVE_INFINITY,
): SerializedDockview | null {
  const ids = rows.flat();
  // the view a tab is behind: one of the rows that has a place of its own
  const hostOf = (id: string) => {
    const host = tabs[id];
    return host !== undefined && ids.includes(host) && tabs[host] === undefined ? host : null;
  };
  const filled = rows
    .map((row) => row.filter((id) => hostOf(id) === null))
    .flatMap((row) => wrap(row, perRow));
  if (filled.length === 0) return null;
  const height = SIZE / filled.length;
  const leaf = (id: string, size: number) => ({
    type: "leaf" as const,
    data: {
      id: `group-${id}`,
      views: [id, ...ids.filter((tab) => hostOf(tab) === id)],
      activeView: id,
    },
    size,
  });
  const layout = {
    grid: {
      root: {
        type: "branch" as const,
        // A row of one view is its leaf: a branch around a single leaf stays behind, empty, when
        // the view is moved away, and then keeps space from a maximized group.
        data: filled.map((row) =>
          row.length === 1
            ? leaf(row[0]!, height)
            : {
                type: "branch" as const,
                data: row.map((id) => leaf(id, SIZE / row.length)),
                size: height,
              },
        ),
        size: SIZE,
      },
      width: SIZE,
      height: SIZE,
      orientation: "VERTICAL",
    },
    panels: Object.fromEntries(
      ids.map((id) => [
        id,
        // the panel component of DockingArea
        { id, contentComponent: "view", params: { viewId: id }, title: titles[id] ?? id },
      ]),
    ),
  };
  return layout as unknown as SerializedDockview;
}
