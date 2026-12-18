// The contract of a view type (docs/architecture.md "View plugins"): one object per kind,
// registered from the kind's own register.ts (src/views/<kind>/register.ts).
import type { FC } from "react";
import type { IconName } from "../app/ui/icons";
import type { HelpTopicId } from "../help/topics";
import type { Condition } from "../model/generated/Condition";
import type { Encodings } from "../model/generated/Encodings";
import type { Interval } from "../model/generated/Interval";
import type { ViewKind } from "../model/generated/ViewKind";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import type { ShelfId } from "../model/viewSpec";

export type { ShelfId };

/** The marks of the inspector; several marks may share a view kind (heatmap and path: map2d). */
export type MarkId =
  | "line"
  | "scatter"
  | "heatmap"
  | "path"
  | "bar"
  | "histogram"
  | "table"
  | "events"
  | "summary"
  | "3d";

export interface MarkDef<S extends ViewSpec = ViewSpec> {
  id: MarkId;
  /** i18n key */
  label: string;
  icon: IconName;
  /** True when the fields on the shelves fit this mark; drives "Show me". */
  accepts(enc: Encodings, ctx: SchemaContext): boolean;
  /** The spec as this mark; keeps id, title and the encodings where they fit. */
  apply(from: ViewSpec, ctx: SchemaContext): S;
}

export interface ShelfDef {
  id: ShelfId;
  /** Takes several fields (y, tooltip). */
  multiple: boolean;
  /** Its chips offer an aggregation. */
  aggregate: boolean;
  /** Its chips offer binning. */
  bin: boolean;
  /**
   * Takes a whole list field as it is (a table column shows the list). Default false: every
   * gesture that adds a list of numbers to this shelf adds its element [0] (listElementRef).
   */
  acceptsWholeList?: boolean;
  /** True when `field` may go on this shelf, else the i18n key of the reason. */
  accepts(field: string, ctx: SchemaContext, spec: ViewSpec): true | string;
}

export interface InspectorProps<S> {
  spec: S;
  ctx: SchemaContext;
  onChange(next: S): void;
}

export interface RendererProps<S> {
  spec: S;
  ctx: SchemaContext;
  width: number;
  height: number;
  onChange(next: S): void;
}

/** What an exporter gets: the view, the session and the time and conditions it shows now. */
export interface ExportContext<S> {
  spec: S;
  ctx: SchemaContext;
  sessionKey: string;
  /** The effective window of the view (its pinned interval, else the global window). */
  window: Interval;
  /** The enabled workspace conditions, none when the view ignores them. */
  conditions: Condition[];
  /** Width of the view in CSS pixels. */
  pixelWidth: number;
}

export interface Exporter<S> {
  id: "png" | "svg" | "csv" | "json";
  /** i18n key */
  label: string;
  run(c: ExportContext<S>): Promise<void>;
}

export interface ViewType<S extends ViewSpec = ViewSpec> {
  kind: ViewKind;
  /** i18n key */
  label: string;
  icon: IconName;
  help: HelpTopicId;
  defaults(ctx: SchemaContext): S;
  /** True when any of its marks accepts the encodings. */
  accepts(encodings: Encodings, ctx: SchemaContext): boolean;
  marks: MarkDef<S>[];
  shelves: ShelfDef[];
  /** The view's own inspector sections (Style), rendered by the inspector. */
  Inspector: FC<InspectorProps<S>>;
  /** Draws the view; gets its data through useViewData(spec). */
  Renderer: FC<RendererProps<S>>;
  exporters: Exporter<S>[];
  /**
   * The spec the Renderer queries when it can differ from the view's own (encodings the server
   * refuses together left out), null while a field is missing the server needs. The view frame
   * reads its counts and failed conditions from this query. Default: the spec as it is.
   */
  asked?(spec: S): ViewSpec | null;
  /**
   * True when the view as it is set up draws nothing at all (every lane hidden): there is nothing
   * to export. Default: never.
   */
  nothingShown?(spec: S): boolean;
  /**
   * The view reads receive times only and ignores `use_stamp` (table, events): the builder offers
   * no "Use header stamp" switch on its chips. Default false.
   */
  ignoresStamp?: boolean;
  /**
   * The spec with the type's style keys that name fields no longer in its encodings removed,
   * called by the inspector after every edit; returns `spec` itself when nothing changes.
   * Default: the spec as it is.
   */
  keepStyleValid?(spec: S, ctx: SchemaContext): S;
}
