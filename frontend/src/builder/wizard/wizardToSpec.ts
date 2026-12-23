// The view the answers of the guided setup ask for. It is built by the same marks and helpers as a
// view built on the shelves, so the inspector shows nothing it could not have made itself.
import type { Encodings } from "../../model/generated/Encodings";
import type { ViewKind } from "../../model/generated/ViewKind";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec, type ShelfId } from "../../model/viewSpec";
import { isNumeric } from "../../views/common2d";
import { positionOf, positionTopics } from "../../views/map2d/defaults";
import { heatmapMark, pathMark } from "../../views/marks2d";
import { scene3dDefaults } from "../../views/scene3d/mark3d";
import { addToShelf, keepAlignValid, shelfDef } from "../shelfLogic";
import { DEFAULT_AGGREGATE, DEFAULT_CELL_M, tableFields, type WizardAnswers } from "./answers";

/** An empty view of `kind` with each field added to its shelf. */
function build(kind: ViewKind, fields: [string | undefined, ShelfId][]): ViewSpec {
  return fields.reduce(
    (spec, [field, shelf]) => (field === undefined ? spec : addFieldToSpec(spec, field, shelf)),
    emptyViewSpec(kind),
  );
}

/** The spec with a part of its encodings replaced. */
const withEncodings = (spec: ViewSpec, patch: Partial<Encodings>): ViewSpec => ({
  ...spec,
  encodings: { ...spec.encodings, ...patch },
});

function overPosition(a: WizardAnswers, ctx: SchemaContext): ViewSpec {
  const entry = a.positionEntry ?? positionTopics(ctx)[0];
  const position = positionOf((entry && ctx.topic(entry)?.fields) || []);
  if (!position) throw new Error("no topic with a position");
  const from = build("map2d", [
    [position.x, "x"],
    [position.y, "y"],
    [a.fields[0], "color"],
  ]);
  if (a.display === "path") return pathMark.apply(from, ctx);
  const cells = heatmapMark.apply(from, ctx);
  const { x, y, color } = cells.encodings;
  const bin = { width: a.cellSize ?? DEFAULT_CELL_M };
  return withEncodings(cells, {
    x: x && { ...x, bin },
    y: y.map((e) => ({ ...e, bin })),
    color: color && { ...color, aggregate: a.aggregate ?? DEFAULT_AGGREGATE },
  });
}

function distribution(a: WizardAnswers, ctx: SchemaContext): ViewSpec {
  const [field = ""] = a.fields;
  const spec = build("histogram", [[field, "x"]]);
  const { x } = spec.encodings;
  if (!x || a.binWidth == null || !isNumeric(field, ctx)) return spec;
  return withEncodings(spec, { x: { ...x, bin: { width: a.binWidth } } });
}

function unaligned(a: WizardAnswers, ctx: SchemaContext): ViewSpec {
  const onY = (fields: string[]) => fields.map((f): [string, ShelfId] => [f, "y"]);
  switch (a.goal) {
    case "over_time":
      // as on the Y shelf, where a field gets the axis of its unit
      return a.fields.reduce(
        (spec, field) => addToShelf(spec, field, "y", shelfDef(spec, "y"), ctx),
        emptyViewSpec("timeseries"),
      );
    case "over_position":
      return overPosition(a, ctx);
    case "compare":
      return build("scatter", [
        [a.fields[0], "x"],
        [a.fields[1], "y"],
      ]);
    case "distribution":
      return distribution(a, ctx);
    case "table":
      return build("table", onY(tableFields(a.fields[0] ?? "", ctx)));
    case "events":
      return build("events", onY(a.fields));
    case "map3d":
      return scene3dDefaults(ctx);
  }
}

/** The view of the answers, with a new id and no title. */
export function wizardToSpec(a: WizardAnswers, ctx: SchemaContext): ViewSpec {
  return keepAlignValid(unaligned(a, ctx), ctx);
}
