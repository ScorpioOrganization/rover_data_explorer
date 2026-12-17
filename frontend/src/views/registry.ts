// The registered view types, one per kind. Each kind registers itself from its register.ts,
// which src/app/plugins.ts imports through a glob before the app renders.
import { useSessionStore } from "../app/stores/sessionStore";
import type { ViewKind } from "../model/generated/ViewKind";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { makeSchemaContext, type SchemaContext } from "../model/schemaContext";
import type { MarkId, ViewType } from "./types";

/** The marks in the order of docs/ui/README.md "Mark". */
export const MARK_ORDER: MarkId[] = [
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
];

/** The usual mark of a kind whose type is not registered (or whose marks give no match). */
const KIND_MARK: Record<ViewKind, MarkId> = {
  timeseries: "line",
  table: "table",
  events: "events",
  summary: "summary",
  map2d: "path",
  scatter: "scatter",
  bar: "bar",
  histogram: "histogram",
  scene3d: "3d",
};

const types = new Map<ViewKind, ViewType>();

/** Registers a view type; throws when a type of the same kind is registered already. */
export function registerView(t: ViewType): void {
  if (types.has(t.kind)) throw new Error(`a view type of kind "${t.kind}" is registered already`);
  types.set(t.kind, t);
}

export function getViewType(kind: ViewKind): ViewType | undefined {
  return types.get(kind);
}

/** Every registered type, in registration order. */
export function allViewTypes(): ViewType[] {
  return [...types.values()];
}

// A context without topics, for markOf before a session is open.
let emptyCtx: SchemaContext | null = null;
function currentCtx(): SchemaContext {
  const ctx = useSessionStore.getState().ctx;
  if (ctx) return ctx;
  emptyCtx ??= makeSchemaContext({ session_key: "", start_ns: 0, end_ns: 0, topics: [] });
  return emptyCtx;
}

function styleMode(spec: ViewSpec): unknown {
  return (spec.style as { mode?: unknown } | null | undefined)?.mode;
}

/** Whether X or a Y has a bin: what tells a heatmap from a path or a scatter. */
function isBinned(spec: ViewSpec): boolean {
  const { x, y } = spec.encodings;
  return x?.bin != null || y.some((e) => e.bin != null);
}

/**
 * The mark of a spec: the first mark of its type whose apply() gives the same kind, the same style
 * mode (style.mode) and the same answer to "X or Y has a bin", with the schema of the open session.
 * Without one, the first whose apply() gives the same answer about bins (a scatter of positions with
 * bins reads as a heatmap, although that mark makes a map of it); else the usual mark of the kind.
 */
export function markOf(spec: ViewSpec): MarkId {
  const type = types.get(spec.kind);
  if (type) {
    const ctx = currentCtx();
    let byBins: MarkId | null = null;
    for (const m of type.marks) {
      let applied: ViewSpec;
      try {
        applied = m.apply(spec, ctx);
      } catch {
        continue; // a mark that cannot take this spec is not its mark
      }
      if (isBinned(applied) !== isBinned(spec)) continue;
      if (applied.kind === spec.kind && styleMode(applied) === styleMode(spec)) return m.id;
      byBins ??= m.id;
    }
    if (byBins !== null) return byBins;
  }
  return KIND_MARK[spec.kind];
}
