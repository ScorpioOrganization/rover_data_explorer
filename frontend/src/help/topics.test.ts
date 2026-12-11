import { describe, expect, it } from "vitest";
import { HELP_TOPIC_IDS } from "./topics";

const M3_IDS = [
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
];

describe("HELP_TOPIC_IDS", () => {
  it("contains the M3 ids", () => {
    for (const id of M3_IDS) expect(HELP_TOPIC_IDS, id).toContain(id);
  });

  it("has no id twice", () => {
    expect(new Set(HELP_TOPIC_IDS).size).toBe(HELP_TOPIC_IDS.length);
  });
});
