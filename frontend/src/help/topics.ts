// Ids of the "?" help popovers. Each id has a title and a body in src/i18n/en/help.json under
// help.<id with "." replaced by "_">. M3.10 added the ids of the 2D views, the builder and the tour, M6.8 the 3D scene.
export const HELP_TOPIC_IDS = [
  "panel.datatree",
  "panel.inspector",
  "panel.conditions",
  "panel.timeline",
  "panel.sessions",
  "view.timeseries",
  "view.table",
  "view.events",
  "view.empty",
  "shelf.x",
  "shelf.y",
  "shelf.color",
  "shelf.size",
  "shelf.split",
  "shelf.filter",
  "shelf.tooltip",
  "inspector.mark",
  "inspector.showme",
  "inspector.align",
  "inspector.style",
  "inspector.export",
  "time.field",
  "view.map2d",
  "view.scatter",
  "view.bar",
  "view.histogram",
  "view.summary",
  "inspector.map2d_layers",
  "inspector.map2d_overlays",
  "inspector.map2d_markers",
  "inspector.binning",
  "inspector.summary_stats",
  "builder.wizard",
  "builder.templates",
  "panel.workspace",
  "help.tour",
  "view.scene3d",
] as const;

export type HelpTopicId = (typeof HELP_TOPIC_IDS)[number];

/** Catalog keys of a topic: "help.<id with . -> _>.title" and ".body". */
export function helpKeys(id: HelpTopicId): { title: string; body: string } {
  const base = `help.${id.replaceAll(".", "_")}`;
  return { title: `${base}.title`, body: `${base}.body` };
}
