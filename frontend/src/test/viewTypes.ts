// Small view types and store setup for the builder tests: kinds that M2 does not register yet
// (table, events, scatter) with one mark each.
import { useSessionStore } from "../app/stores/sessionStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import { entryOf } from "../model/fieldRef";
import type { Encodings } from "../model/generated/Encodings";
import type { ViewKind } from "../model/generated/ViewKind";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { makeSchemaContext, type SchemaContext } from "../model/schemaContext";
import { emptyViewSpec } from "../model/viewSpec";
import type { MarkId, ShelfDef, ShelfId, ViewType } from "../views/types";
import { testSchema } from "./fixtures/schema";

export const testCtx: SchemaContext = makeSchemaContext(testSchema);

/** A shelf that takes every field. */
export function anyShelf(id: ShelfId, extra: Partial<ShelfDef> = {}): ShelfDef {
  return {
    id,
    multiple: id === "y" || id === "tooltip" || id === "filter",
    aggregate: false,
    bin: false,
    accepts: () => true,
    ...extra,
  };
}

/** A view type of `kind` with one mark `mark` (label "test.mark.<mark>") accepted by `accepts`. */
export function testViewType(
  kind: ViewKind,
  mark: MarkId,
  accepts: (enc: Encodings, ctx: SchemaContext) => boolean,
  shelves: ShelfId[] = ["x", "y", "color", "filter", "tooltip"],
): ViewType {
  return {
    kind,
    label: `test.kind.${kind}`,
    icon: "line",
    help: "view.empty",
    defaults: () => emptyViewSpec(kind),
    accepts,
    marks: [
      {
        id: mark,
        label: `test.mark.${mark}`,
        icon: "line",
        accepts,
        apply: (from) => ({ ...from, kind, style: from.kind === kind ? from.style : {} }),
      },
    ],
    shelves: shelves.map((id) => anyShelf(id)),
    Inspector: () => null,
    Renderer: () => null,
    exporters: [],
  };
}

/** Entries of the Y fields. */
export function yEntries(enc: Encodings): string[] {
  return [...new Set(enc.y.map((e) => entryOf(e.field)).filter((e) => e !== null))];
}

/** A spec of `kind` with the given encodings (others empty). */
export function specOf(kind: ViewKind, enc: Partial<Encodings>): ViewSpec {
  const spec = emptyViewSpec(kind);
  return { ...spec, encodings: { ...spec.encodings, ...enc } };
}

/** An encoding of `field` without options. */
export function enc(field: string) {
  return { field, aggregate: null, bin: null, time_format: null, use_stamp: false };
}

const initial = {
  session: useSessionStore.getState(),
  workspace: useWorkspaceStore.getState(),
};

/** Resets the stores and opens the test session (schema and ctx). */
export function openTestSession(): void {
  useSessionStore.setState(initial.session, true);
  useWorkspaceStore.setState(initial.workspace, true);
  useSessionStore.setState({
    key: testSchema.session_key,
    schema: testSchema,
    ctx: testCtx,
  });
}
