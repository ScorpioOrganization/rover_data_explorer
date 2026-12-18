// The views, layout and conditions of the open workspace. Every change that a saved Workspace
// holds sets `dirty`; markSaved clears it. Window and playhead live in the time store and are
// part of toWorkspace() and load().
import { create } from "zustand";
import { ApiError } from "../../data/api";
import i18n from "../../i18n";
import type { Condition } from "../../model/generated/Condition";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { Workspace } from "../../model/generated/Workspace";
import { addFieldChecked } from "../../builder/shelfLogic";
import { sameJson } from "../../model/sameJson";
import { SPEC_VERSION, emptyViewSpec } from "../../model/viewSpec";
import { keepViewValid } from "../../views/keepViewValid";
import { forgetView } from "../../views/viewHandles";
import { useSessionStore } from "./sessionStore";
import { useTimeStore } from "./timeStore";
import { newId } from "../../model/ids";

/** The Workspace version this build writes and reads. */
export const WORKSPACE_VERSION = 1;
/** Name of the autosaved workspace. */
export const DEFAULT_WORKSPACE = "default";

export interface WorkspaceState {
  name: string;
  /** Views by id; an object sorts ids that look like numbers, so the order is in viewOrder. */
  views: Record<string, ViewSpec>;
  /** The ids of `views` in the order they were added or loaded in. */
  viewOrder: string[];
  /** The dockview layout, opaque here. */
  layout: unknown | null;
  selectedViewId: string | null;
  conditions: Condition[];
  dirty: boolean;
  addView(spec: ViewSpec): string;
  /** Nothing changes (not even `dirty`) when `f` gives an equal spec. */
  updateView(id: string, f: (s: ViewSpec) => ViewSpec): void;
  removeView(id: string): void;
  /**
   * A copy with a new id (its filters too), the title gets t("workspace.copySuffix") unless it is
   * empty.
   */
  duplicateView(id: string): string;
  /** Replaces the view by `defaults`, keeping its id. */
  resetView(id: string, defaults: ViewSpec): void;
  selectView(id: string | null): void;
  setLayout(layout: unknown): void;
  /**
   * Adds a field to the selected view, or to a new (selected) empty view when none is, with the
   * rule of the inspector shelves (addFieldChecked: a list of numbers adds its element [0]).
   * Returns true, or the translated reason of a refusal; a refused field changes nothing.
   */
  addFieldToSelected(field: string): true | string;
  addCondition(c: Condition): void;
  updateCondition(id: string, f: (c: Condition) => Condition): void;
  removeCondition(id: string): void;
  /**
   * Takes a saved workspace (also window and playhead); throws ApiError unsupported_version. The
   * align and style of every view are kept valid for the open session (keepViewValid).
   */
  load(ws: Workspace): void;
  toWorkspace(sessionKey: string): Workspace;
  markSaved(): void;
}

/** The views of the workspace in their order; a view missing in `viewOrder` comes last. */
export function viewsInOrder(s: Pick<WorkspaceState, "views" | "viewOrder">): ViewSpec[] {
  const listed = new Set(s.viewOrder);
  const rest = Object.keys(s.views).filter((id) => !listed.has(id));
  return [...s.viewOrder, ...rest].flatMap((id) => s.views[id] ?? []);
}

function unsupported(what: string, found: number): ApiError {
  return new ApiError(0, "unsupported_version", `${what} version ${found} is not supported`);
}

export const useWorkspaceStore = create<WorkspaceState>()((set, get) => {
  /** Sets `patch` and marks the workspace changed. */
  const change = (patch: Partial<WorkspaceState>) => set({ ...patch, dirty: true });

  /** `views` and `viewOrder` with `spec` replaced, or added at the end. */
  const withView = (spec: ViewSpec) => {
    const { views, viewOrder } = get();
    return {
      views: { ...views, [spec.id]: spec },
      viewOrder: spec.id in views ? viewOrder : [...viewOrder, spec.id],
    };
  };

  return {
    name: DEFAULT_WORKSPACE,
    views: {},
    viewOrder: [],
    layout: null,
    selectedViewId: null,
    conditions: [],
    dirty: false,
    addView(spec) {
      change(withView(spec));
      return spec.id;
    },
    updateView(id, f) {
      const spec = get().views[id];
      if (!spec) return;
      const next = f(spec);
      if (!sameJson(next, spec)) change({ views: { ...get().views, [id]: next } });
    },
    removeView(id) {
      if (!(id in get().views)) return;
      const views = { ...get().views };
      delete views[id];
      const selectedViewId = get().selectedViewId === id ? null : get().selectedViewId;
      change({ views, viewOrder: get().viewOrder.filter((v) => v !== id), selectedViewId });
      forgetView(id);
    },
    duplicateView(id) {
      const spec = get().views[id];
      if (!spec) throw new Error(`no view ${id}`);
      const copy: ViewSpec = { ...structuredClone(spec), id: newId() };
      copy.filters = copy.filters.map((c) => ({ ...c, id: newId() }));
      if (copy.title !== "") copy.title += i18n.t("workspace.copySuffix");
      return get().addView(copy);
    },
    resetView(id, defaults) {
      if (!(id in get().views)) return;
      change({ views: { ...get().views, [id]: { ...structuredClone(defaults), id } } });
    },
    selectView(id) {
      set({ selectedViewId: id });
    },
    setLayout(layout) {
      change({ layout });
    },
    addFieldToSelected(field) {
      const ctx = useSessionStore.getState().ctx;
      if (ctx === null) return i18n.t("datatree.noSession");
      const id = get().selectedViewId;
      const selected = id === null ? undefined : get().views[id];
      const result = addFieldChecked(selected ?? emptyViewSpec(), field, ctx);
      if ("refused" in result) return result.refused;
      change({ ...withView(result.spec), selectedViewId: result.spec.id });
      return true;
    },
    addCondition(c) {
      change({ conditions: [...get().conditions, c] });
    },
    updateCondition(id, f) {
      change({ conditions: get().conditions.map((c) => (c.id === id ? f(c) : c)) });
    },
    removeCondition(id) {
      change({ conditions: get().conditions.filter((c) => c.id !== id) });
    },
    load(ws) {
      if (ws.workspace_version !== WORKSPACE_VERSION) {
        throw unsupported("workspace", ws.workspace_version);
      }
      const bad = ws.views.find((v) => v.spec_version !== SPEC_VERSION);
      if (bad) throw unsupported("view", bad.spec_version);
      // an align or style that does not fit the view's topics would change what it shows silently
      // until the next edit
      const ctx = useSessionStore.getState().ctx;
      const views = Object.fromEntries(ws.views.map((v) => [v.id, keepViewValid(v, ctx)]));
      for (const id of Object.keys(get().views)) if (!(id in views)) forgetView(id);
      set({
        name: ws.name,
        views,
        viewOrder: [...new Set(ws.views.map((v) => v.id))],
        layout: ws.layout ?? null,
        selectedViewId: null,
        conditions: ws.conditions,
        dirty: false,
      });
      const time = useTimeStore.getState();
      if (time.session) time.init(time.session, ws.window, ws.playhead_ns);
      else useTimeStore.setState({ window: ws.window, playheadNs: ws.playhead_ns });
    },
    toWorkspace(sessionKey) {
      const { name, layout, conditions } = get();
      const time = useTimeStore.getState();
      return {
        workspace_version: WORKSPACE_VERSION,
        name,
        session_key: sessionKey,
        layout,
        views: viewsInOrder(get()),
        conditions,
        window: time.window,
        playhead_ns: time.playheadNs,
        // the saved revision is the persistence's business (useWorkspacePersistence)
        revision: 0,
      };
    },
    markSaved() {
      set({ dirty: false });
    },
  };
});
