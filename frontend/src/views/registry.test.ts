import { beforeEach, describe, expect, it } from "vitest";
import { useSessionStore } from "../app/stores/sessionStore";
import type { ViewKind } from "../model/generated/ViewKind";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { makeSchemaContext } from "../model/schemaContext";
import { emptyViewSpec } from "../model/viewSpec";
import { testSchema } from "../test/fixtures/schema";
import { MARK_ORDER, allViewTypes, getViewType, markOf, registerView } from "./registry";
import type { MarkDef, ViewType } from "./types";

function mark(id: MarkDef["id"], kind: ViewKind, mode?: string): MarkDef {
  return {
    id,
    label: `views.test.${id}`,
    icon: "line",
    accepts: () => true,
    apply: (from) => ({ ...from, kind, style: mode === undefined ? {} : { mode } }),
  };
}

function viewType(kind: ViewKind, marks: MarkDef[]): ViewType {
  return {
    kind,
    label: `views.test.${kind}`,
    icon: "line",
    help: "view.empty",
    defaults: () => emptyViewSpec(kind),
    accepts: () => true,
    marks,
    shelves: [],
    Inspector: () => null,
    Renderer: () => null,
    exporters: [],
  };
}

const initialSession = useSessionStore.getState();

beforeEach(() => {
  useSessionStore.setState(initialSession, true);
});

describe("registry", () => {
  it("registers, gets and lists view types", () => {
    const table = viewType("table", [mark("table", "table")]);
    const events = viewType("events", [mark("events", "events")]);
    registerView(table);
    registerView(events);
    expect(getViewType("table")).toBe(table);
    expect(getViewType("events")).toBe(events);
    expect(getViewType("bar")).toBeUndefined();
    expect(allViewTypes()).toEqual(expect.arrayContaining([table, events]));
    expect(MARK_ORDER).toEqual([
      "line",
      "scatter",
      "heatmap",
      "path",
      "bar",
      "histogram",
      "table",
      "events",
      "summary",
      "3d",
    ]);
  });

  it("rejects a second type of the same kind", () => {
    registerView(viewType("summary", [mark("summary", "summary")]));
    expect(() => registerView(viewType("summary", [mark("summary", "summary")]))).toThrow(
      /summary/,
    );
  });

  it("markOf finds the mark of a spec", () => {
    useSessionStore.setState({ ctx: makeSchemaContext(testSchema) });
    // path keeps no style mode; heatmap sets mode "bins" (an M3 like pair on one kind)
    registerView(viewType("map2d", [mark("path", "map2d"), mark("heatmap", "map2d", "bins")]));
    const spec = (style: ViewSpec["style"]): ViewSpec => ({ ...emptyViewSpec("map2d"), style });
    expect(markOf(spec({}))).toBe("path");
    expect(markOf(spec({ mode: "bins" }))).toBe("heatmap");
    // the bin of X or Y counts as well
    const cells: MarkDef = {
      ...mark("heatmap", "histogram"),
      apply: (from) => ({
        ...from,
        kind: "histogram",
        encodings: { ...from.encodings, x: { ...X, bin: { width: 2 } } },
      }),
    };
    const X = { field: "a.b", aggregate: null, bin: null, time_format: null, use_stamp: false };
    const plain: MarkDef = {
      ...mark("histogram", "histogram"),
      apply: (from) => ({ ...from, kind: "histogram", encodings: { ...from.encodings, x: X } }),
    };
    registerView(viewType("histogram", [cells, plain]));
    const flat = emptyViewSpec("histogram");
    expect(markOf({ ...flat, encodings: { ...flat.encodings, x: X } })).toBe("histogram");
    const wide = { ...X, bin: { width: 9 } };
    expect(markOf({ ...flat, encodings: { ...flat.encodings, x: wide } })).toBe("heatmap");
    // a mark whose apply() gives another kind is not the mark of this spec
    registerView(viewType("scatter", [mark("heatmap", "map2d"), mark("scatter", "scatter")]));
    expect(markOf(emptyViewSpec("scatter"))).toBe("scatter");
    // a kind without a registered type falls back to its usual mark
    expect(markOf(emptyViewSpec("timeseries"))).toBe("line");
    expect(markOf(emptyViewSpec("scene3d"))).toBe("3d");
  });
});
