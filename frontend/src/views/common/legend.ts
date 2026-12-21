// Series hidden by a click in the legend. A rebuild of the chart forgets the click, so the views keep
// the names in their style.

/**
 * The hidden names after the ECharts event `legendselectchanged`. Names that are not in the legend
 * now (another window has other series) keep their state.
 */
export function hiddenAfter(event: unknown, hidden: string[]): string[] {
  const selected = (event as { selected?: Record<string, boolean> }).selected ?? {};
  const off = Object.keys(selected).filter((name) => !selected[name]);
  return [...hidden.filter((name) => !(name in selected)), ...off];
}

/** The `selected` of a legend with `names`. */
export function selectedNames(names: string[], hidden: string[]): Record<string, boolean> {
  return Object.fromEntries(names.map((name) => [name, !hidden.includes(name)]));
}
