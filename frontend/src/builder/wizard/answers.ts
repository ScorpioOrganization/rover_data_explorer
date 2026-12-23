// The answers of the guided setup: which goals there are, which fields each one offers and the
// sentence that says what the new view will show.
import type { TFunction } from "i18next";
import { AGGREGATES } from "../ChipMenu";
import { TIME_FIELD, isTime } from "../../model/fieldRef";
import type { Aggregate } from "../../model/generated/Aggregate";
import type { ViewKind } from "../../model/generated/ViewKind";
import { listElementRef, type SchemaContext } from "../../model/schemaContext";
import { emptyViewSpec, type ShelfId } from "../../model/viewSpec";
import { isNumeric, unitOf } from "../../views/common2d";
import { positionTopics } from "../../views/map2d/defaults";
import { CELL_M } from "../../views/marks2d";
import { getViewType } from "../../views/registry";
import { voxelEntries } from "../../views/scene3d/mark3d";

export type WizardGoal =
  "over_time" | "over_position" | "compare" | "distribution" | "map3d" | "table" | "events";

export interface WizardAnswers {
  goal: WizardGoal;
  /** FieldRefs; for a table the one entry. */
  fields: string[];
  /** over_position, default "heatmap" */
  display?: "path" | "heatmap";
  /** over_position, default the first of positionTopics */
  positionEntry?: string;
  /** heatmap, default "mean" */
  aggregate?: Aggregate;
  /** heatmap, in metres, default 2 */
  cellSize?: number;
  /** distribution of a number, null is automatic */
  binWidth?: number | null;
}

/** The defaults of the options that are not answered. */
export const DEFAULT_AGGREGATE: Aggregate = "mean";
export const DEFAULT_CELL_M = CELL_M;

/** The list a table of `entry` shows: the first one when the main table has no field, else none. */
const shownList = (entry: string, ctx: SchemaContext) => {
  const topic = ctx.topic(entry);
  return topic?.fields.length === 0 ? topic.children[0] : undefined;
};

/** The fields of a table of `entry`: its main table, else its first list of messages. */
export function tableFields(entry: string, ctx: SchemaContext): string[] {
  const fields = shownList(entry, ctx)?.fields ?? ctx.topic(entry)?.fields ?? [];
  return fields.map((f) => f.field);
}

/** The shelf a goal puts its fields on; its rule decides which fields the goal offers. */
const SHELF: Partial<Record<WizardGoal, [ViewKind, ShelfId]>> = {
  over_time: ["timeseries", "y"],
  over_position: ["map2d", "color"],
  compare: ["scatter", "x"],
  distribution: ["histogram", "x"],
  events: ["events", "y"],
};

/** What a goal leaves out although the shelf takes it. */
function offers(goal: WizardGoal, field: string, ctx: SchemaContext): boolean {
  const info = ctx.field(field);
  switch (goal) {
    case "over_position":
      // the mean of state codes says nothing
      return isNumeric(field, ctx) || info?.ty === "bool";
    case "compare":
      return true;
    case "events":
      return info?.ty === "enum" || info?.ty === "bool" || info?.role === "counter";
    default:
      return !isTime(field);
  }
}

/**
 * The fields offered for a goal, in schema order; for a table the topics. Fields of a message list
 * ("a[].b") are not offered: a view without a split mixes the elements (all CAN devices in one
 * line), and the server aligns them with no other topic. The shelves take them, with Split by.
 */
export function fieldChoices(goal: WizardGoal, ctx: SchemaContext): string[] {
  const { topics } = ctx.schema;
  if (goal === "table") {
    return topics.map((t) => t.entry).filter((e) => tableFields(e, ctx).length > 0);
  }
  const [kind, shelf] = SHELF[goal] ?? [];
  const def = kind && getViewType(kind)?.shelves.find((s) => s.id === shelf);
  if (!def) return [];
  const spec = emptyViewSpec(kind);
  const fields = topics.flatMap((t) => t.fields);
  return [TIME_FIELD, ...fields.map((f) => listElementRef(f.field, ctx))].filter(
    (f) => def.accepts(f, ctx, spec) === true && offers(goal, f, ctx),
  );
}

/** True when the fields of the goal are all chosen. */
export function fieldsReady(a: WizardAnswers): boolean {
  if (a.goal === "map3d") return true; // no fields to choose
  if (a.goal !== "compare") return a.fields.length > 0;
  // Time against Time reads no topic
  return a.fields.length === 2 && a.fields.every(Boolean) && !a.fields.every(isTime);
}

/** One sentence with what the view will show. */
export function describeAnswers(a: WizardAnswers, ctx: SchemaContext, t: TFunction): string {
  const name = (f: string) => (isTime(f) ? t("wizard.time") : f);
  const [first = "", second = ""] = a.fields.map(name);
  const fields = a.fields.map(name).join(", ");
  switch (a.goal) {
    case "over_time":
      return t("wizard.describe.over_time", { fields });
    case "over_position": {
      const entry = a.positionEntry ?? positionTopics(ctx)[0] ?? "";
      if (a.display === "path") return t("wizard.describe.path", { field: first, entry });
      const aggregate = a.aggregate ?? DEFAULT_AGGREGATE;
      const key = AGGREGATES.find(([id]) => id === aggregate)?.[1] ?? aggregate;
      const cell = a.cellSize ?? DEFAULT_CELL_M;
      return t("wizard.describe.heatmap", { field: first, aggregate: t(key), cell, entry });
    }
    case "compare":
      return t("wizard.describe.compare", { x: first, y: second });
    case "distribution": {
      if (!isNumeric(a.fields[0] ?? "", ctx)) {
        return t("wizard.describe.distribution_values", { field: first });
      }
      if (a.binWidth == null) return t("wizard.describe.distribution_auto", { field: first });
      const width = `${a.binWidth} ${unitOf(a.fields[0] ?? "", ctx)}`.trim();
      return t("wizard.describe.distribution_width", { field: first, width });
    }
    case "table": {
      const list = shownList(first, ctx)?.field;
      return list === undefined
        ? t("wizard.describe.table", { entry: first })
        : t("wizard.describe.table_list", { list });
    }
    case "events":
      return t("wizard.describe.events", { fields });
    case "map3d":
      return t("wizard.describe.map3d", { entry: voxelEntries(ctx)[0] ?? "" });
  }
}

/**
 * The title the new view gets: empty where the view names itself after its Y fields, which then
 * follows later changes of the shelves.
 */
export function suggestTitle(a: WizardAnswers, ctx: SchemaContext, t: TFunction): string {
  const name = (f: string) => (isTime(f) ? t("wizard.time") : f);
  const [field = "", second = ""] = a.fields.map(name);
  switch (a.goal) {
    case "over_position":
      return t("wizard.title.over_position", {
        field,
        entry: a.positionEntry ?? positionTopics(ctx)[0] ?? "",
      });
    case "compare":
      return t("wizard.title.compare", { x: field, y: second });
    case "distribution":
      return t("wizard.title.distribution", { field });
    case "table":
      return field;
    default:
      return "";
  }
}
