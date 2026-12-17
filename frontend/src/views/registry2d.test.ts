import { describe, expect, it } from "vitest";
import i18n from "../i18n";
import "./bar/register";
import "./histogram/register";
import "./map2d/register";
import "./scatter/register";
import "./summary/register";
import { registeredMarks } from "../builder/shelfLogic";
import { getViewType } from "./registry";

const KINDS = ["map2d", "scatter", "bar", "histogram", "summary"] as const;

describe("registry", () => {
  it("has the five M3 view types with help topics", () => {
    for (const k of KINDS) expect(getViewType(k)?.help).toBe(`view.${k}`);
  });

  it("offers their marks once, in the order of the inspector, with a label", () => {
    expect(KINDS.map((k) => getViewType(k)?.marks.map((m) => m.id))).toEqual([
      ["path", "heatmap"],
      ["scatter", "heatmap"],
      ["bar"],
      ["histogram"],
      ["summary"],
    ]);
    expect(registeredMarks().map(({ mark }) => i18n.t(mark.label))).toEqual([
      "Scatter",
      "Heatmap",
      "Path",
      "Bar",
      "Histogram",
      "Summary",
    ]);
  });
});
