// The views, layout and conditions of the open workspace. Every change that a saved Workspace
// holds sets `dirty`; markSaved clears it. Window and playhead live in the time store and are
// part of toWorkspace() and load().
import { create } from "zustand";
import { ApiError } from "../../data/api";
import i18n from "../../i18n";
import type { Condition } from "../../model/generated/Condition";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { Workspace } from "../../model/generated/Workspace";
import { SPEC_VERSION, addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { useTimeStore } from "./timeStore";

/** The Workspace version this build writes and reads. */
export const WORKSPACE_VERSION = 1;
/** Name of the autosaved workspace. */
export const DEFAULT_WORKSPACE = "default";

export interface WorkspaceState {
  name: string;
  /** Views by id, in the order they were added. */
  views: Record<string, ViewSpec>;
  /** The dockview layout, opaque here. */
  layout: unknown | null;
  selectedViewId: string | null;
  conditions: Condition[];
  dirty: boolean;
  addView(spec: ViewSpec): string;
  updateView(id: string, f: (s: ViewSpec) => ViewSpec): void;
  removeView(id: string): void;
  /** A copy with a new id, the title gets t("workspace.copySuffix") unless it is empty. */
  duplicateView(id: string): string;
  /** Replaces the view by `defaults`, keeping its id. */
  resetView(id: string, defaults: ViewSpec): void;
  selectView(id: string | null): void;
  setLayout(layout: unknown): void;
  /** Adds a field to the selected view; creates (and selects) an empty view first when none is. */
  addFieldToSelected(field: string): void;
  addCondition(c: Condition): void;
  updateCondition(id: string, f: (c: Condition) => Condition): void;
  removeCondition(id: string): void;
  /** Takes a saved workspace (also window and playhead); throws ApiError unsupported_version. */
  load(ws: Workspace): void;
  toWorkspace(sessionKey: string): Workspace;
  markSaved(): void;
}

function unsupported(what: string, found: number): ApiError {
  return new ApiError(0, "unsupported_version", `${what} version ${found} is not supported`);
}

export const useWorkspaceStore = create<WorkspaceState>()((set, get) => {
  /** Sets `patch` and marks the workspace changed. */
  const change = (patch: Partial<WorkspaceState>) => set({ ...patch, dirty: true });

  return {
    name: DEFAULT_WORKSPACE,
    views: {},
    layout: null,
    selectedViewId: null,
    conditions: [],
    dirty: false,
    addView(spec) {
      change({ views: { ...get().views, [spec.id]: spec } });
      return spec.id;
    },
    updateView(id, f) {
      const spec = get().views[id];
      if (!spec) return;
      change({ views: { ...get().views, [id]: f(spec) } });
    },
    removeView(id) {
      if (!(id in get().views)) return;
      const views = { ...get().views };
      delete views[id];
      const selectedViewId = get().selectedViewId === id ? null : get().selectedViewId;
      change({ views, selectedViewId });
    },
    duplicateView(id) {
      const spec = get().views[id];
      if (!spec) throw new Error(`no view ${id}`);
      const copy: ViewSpec = { ...structuredClone(spec), id: crypto.randomUUID() };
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
      let id = get().selectedViewId;
      if (id === null || !(id in get().views)) {
        id = get().addView(emptyViewSpec());
        set({ selectedViewId: id });
      }
      get().updateView(id, (s) => addFieldToSpec(s, field));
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
      const views: Record<string, ViewSpec> = {};
      // style is always an object (R-M2-5), also in a file written by hand
      for (const v of ws.views) views[v.id] = { ...v, style: v.style ?? {} };
      set({
        name: ws.name,
        views,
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
      const { name, layout, views, conditions } = get();
      const time = useTimeStore.getState();
      return {
        workspace_version: WORKSPACE_VERSION,
        name,
        session_key: sessionKey,
        layout,
        views: Object.values(views),
        conditions,
        window: time.window,
        playhead_ns: time.playheadNs,
      };
    },
    markSaved() {
      set({ dirty: false });
    },
  };
});
