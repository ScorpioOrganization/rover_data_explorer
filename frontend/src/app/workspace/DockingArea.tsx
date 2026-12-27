import {
  DockviewReact,
  themeDark,
  type DockviewApi,
  type IDockviewPanelProps,
  type SerializedDockview,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useWorkspaceLoaded } from "../persistence/loadState";
import { useSessionStore } from "../stores/sessionStore";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { Still } from "../ui/Still";
import { MaximizeButton } from "./MaximizeButton";
import { MIN_GROUP_HEIGHT, reportDockWidth } from "./panelSize";
import { PanelVisibleContext, useIsVisible } from "./panelVisible";
import { StartPanel } from "./StartPanel";
import { ViewFrame, useViewTitle } from "./ViewFrame";
import "./workspace.css";

/** Params of the dockview panel of a view; the panel id is the view id too. */
interface ViewPanelParams {
  viewId: string;
}

/** The panel component "view": the frame of one view, its title on the dockview tab. */
function ViewPanel(p: IDockviewPanelProps<ViewPanelParams>) {
  const spec = useWorkspaceStore((s) => s.views[p.params.viewId]);
  const title = useViewTitle(spec);
  const { api } = p;
  const isVisible = useIsVisible(api);
  useEffect(() => {
    if (api.title !== title) api.setTitle(title);
  }, [api, title]);
  return (
    <PanelVisibleContext.Provider value={isVisible}>
      <ViewFrame viewId={p.params.viewId} />
    </PanelVisibleContext.Provider>
  );
}

const COMPONENTS = { view: ViewPanel };

type GridNode = { type: "leaf" | "branch"; data: unknown; size?: number };

/** The node without empty branches and branches around one leaf; null when nothing is left. */
function tidyNode(node: GridNode): GridNode | null {
  if (node.type !== "branch") return node;
  const data = (node.data as GridNode[]).map(tidyNode).filter((n) => n !== null);
  const [only] = data;
  if (only === undefined) return null;
  if (data.length === 1 && only.type === "leaf") return { ...only, size: node.size };
  return { ...node, data };
}

/**
 * A saved layout as dockview would have made it itself. Template layouts saved before had a branch
 * around the view of a one view row, which outlives the view when it is moved away.
 */
function tidy(layout: SerializedDockview): SerializedDockview {
  const root = layout.grid?.root as unknown as GridNode | undefined;
  if (root?.type !== "branch") return layout;
  const data = (root.data as GridNode[]).map(tidyNode).filter((n) => n !== null);
  return {
    ...layout,
    grid: { ...layout.grid, root: { ...root, data } as unknown as typeof layout.grid.root },
  };
}

/** Two size proportions closer than this (of the parent's size) are the same layout. */
const PROPORTION_TOLERANCE = 0.01;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * What of a dockview layout (api.toJSON()) the user edits: the panels, groups and splits, with
 * each split's sizes as proportions of its parent. The active group and each group's active panel
 * are dropped (selecting is not an edit), so are the minimum sizes and the maximized group
 * (neither is one), and so are the pixel sizes of the grid, which follow the window. A resize
 * keeps the proportions (dockview lays out proportionally) unless panels reach their minimum size;
 * a sash drag does not.
 */
function layoutShape(layout: unknown): Json {
  const walk = (v: unknown): Json => {
    if (Array.isArray(v)) return v.map(walk);
    if (v === null || typeof v !== "object") return (v ?? null) as Json;
    const o = { ...(v as Record<string, unknown>) };
    delete o.activeGroup; // the layout
    delete o.constraints; // a group: its minimum size
    delete o.minimumWidth; // a panel or group: the same
    delete o.minimumHeight;
    if (Array.isArray(o.views)) delete o.activeView; // a group
    if (o.root && typeof o.orientation === "string") {
      // a grid: its pixel size and the size across its root branch
      delete o.width;
      delete o.height;
      delete o.maximizedNode;
      o.root = { ...(o.root as Record<string, unknown>), size: 1 };
    }
    if (o.type === "branch" && Array.isArray(o.data)) {
      const children = o.data as Record<string, unknown>[];
      const total = children.reduce((sum, c) => sum + (Number(c.size) || 0), 0);
      o.data = children.map((c) => ({ ...c, size: total > 0 ? (Number(c.size) || 0) / total : 0 }));
    }
    const out: Record<string, Json> = {};
    for (const [k, x] of Object.entries(o)) if (x !== undefined) out[k] = walk(x);
    return out;
  };
  return walk(layout);
}

/** A shape without the sizes of its splits: what is left changes only by moving panels. */
function withoutSizes(v: Json): Json {
  if (Array.isArray(v)) return v.map(withoutSizes);
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => k !== "size")
      .map(([k, x]) => [k, withoutSizes(x)]),
  );
}

/** Equal layout shapes; numbers may differ by PROPORTION_TOLERANCE (pixel rounding). */
function sameShape(a: Json, b: Json): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= PROPORTION_TOLERANCE;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => sameShape(x, b[i] as Json));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    return keys.every((k) => k in b && sameShape(a[k] as Json, b[k] as Json));
  }
  return a === b;
}

/**
 * Keeps the dockview layout and the workspace store in step: hydrates from `layout` (on mount and
 * when a workspace is loaded), adds a panel for a view without one (right of the selected view,
 * else at the root), removes the view when its panel closes and a panel when its view is removed,
 * writes the layout back when its shape (layoutShape) changes and selects the view of the active
 * panel. After a load without a selected view it selects the active panel's view, else the first.
 */
function useDockSync(api: DockviewApi | null): void {
  useEffect(() => {
    if (!api) return;
    const store = useWorkspaceStore;
    // While true, panel events come from our own changes (hydration, sync), not from the user.
    let busy = false;
    // The layout object this hook wrote last; any other new layout in the store is a load.
    let written: unknown = undefined;
    // The shape of the layout last hydrated or written: the same shape is not a user change.
    let shape: Json = null;
    // The size of the area then, or when the user last pressed a pointer. New proportions that
    // come with another size are not the user's: a smaller window pushes panels to their minimum.
    // (dockview reports no resize, so a press says that what follows is the user's.)
    let area = "";
    const areaNow = () => `${api.width}x${api.height}`;
    const onPress = () => {
      area = areaNow();
    };
    document.addEventListener("pointerdown", onPress, true);

    const hydrate = (layout: unknown) => {
      busy = true;
      try {
        if (layout) api.fromJSON(tidy(layout as SerializedDockview));
        else api.clear();
      } catch {
        api.clear(); // a layout this version cannot read: start from the views alone
      } finally {
        busy = false;
      }
      shape = layoutShape(api.toJSON());
      area = areaNow();
    };

    // A loaded workspace has no selected view: select the active panel's, else the first.
    const selectAfterLoad = () => {
      const { views, selectedViewId, selectView } = store.getState();
      if (selectedViewId !== null) return;
      const active = api.activePanel?.id;
      const id = active !== undefined && active in views ? active : store.getState().viewOrder[0];
      if (id !== undefined) selectView(id);
    };

    const syncPanels = () => {
      const { views } = store.getState();
      busy = true;
      try {
        for (const panel of [...api.panels]) if (!(panel.id in views)) api.removePanel(panel);
      } finally {
        busy = false;
      }
      for (const id of store.getState().viewOrder) {
        if (api.getPanel(id)) continue;
        const selected = store.getState().selectedViewId;
        const reference = selected !== null ? api.getPanel(selected) : undefined;
        api.addPanel<ViewPanelParams>({
          id,
          component: "view",
          params: { viewId: id },
          position: reference
            ? { referencePanel: reference.id, direction: "right" }
            : api.groups.length > 0
              ? { direction: "right" }
              : undefined,
        });
      }
    };

    const initial = store.getState().layout;
    if (initial) hydrate(initial);
    else shape = layoutShape(api.toJSON());
    written = initial;
    area = areaNow();
    syncPanels();
    if (initial) selectAfterLoad();

    const subscriptions = [
      api.onDidRemovePanel((panel) => {
        if (busy) return;
        if (panel.id in store.getState().views) store.getState().removeView(panel.id);
      }),
      api.onDidActivePanelChange((e) => {
        if (busy || !e.panel) return;
        if (store.getState().selectedViewId !== e.panel.id) store.getState().selectView(e.panel.id);
      }),
      api.onDidLayoutChange(() => {
        // Maximizing is not saved, and the small area it has can change the proportions.
        if (api.hasMaximizedGroup()) return;
        // an activation or a resize keeps the shape: no write, so no dirty workspace
        const layout = api.toJSON();
        const next = layoutShape(layout);
        const resized = areaNow() !== area;
        area = areaNow();
        if (sameShape(next, shape)) return;
        const sizesOnly = sameShape(withoutSizes(next), withoutSizes(shape));
        shape = next;
        if (resized && sizesOnly) return;
        written = layout;
        store.getState().setLayout(layout);
      }),
    ];
    const unsubscribe = store.subscribe((s, prev) => {
      if (s.layout !== prev.layout && s.layout !== written) {
        written = s.layout;
        hydrate(s.layout);
        syncPanels();
        selectAfterLoad();
      } else if (s.views !== prev.views) {
        syncPanels();
      }
    });
    return () => {
      document.removeEventListener("pointerdown", onPress, true);
      unsubscribe();
      for (const d of subscriptions) d.dispose();
    };
  }, [api]);
}

/**
 * Holds every group at its minimum height and keeps the canvas, which the dockview fills, at least
 * as high as dockview says all of them need: the scroll container around it then scrolls. There is
 * no minimum width, so views side by side get narrower and nothing scrolls sideways. While a
 * group is maximized the canvas is the visible area, and restoring returns to the scroll position.
 */
function usePanelSizes(api: DockviewApi | null) {
  const scroll = useRef<HTMLDivElement>(null);
  const [minHeight, setMinHeight] = useState(0);
  const [maximized, setMaximized] = useState(false);
  const scrolled = useRef(0);

  useEffect(() => {
    if (!api) return;
    const update = () => {
      for (const { api: group, minimumHeight: height } of api.groups) {
        if (height !== MIN_GROUP_HEIGHT) group.setConstraints({ minimumHeight: MIN_GROUP_HEIGHT });
      }
      const max = api.hasMaximizedGroup();
      setMaximized(max);
      // dockview counts hidden groups as 0, so keep the last sizes while maximized
      if (max) return;
      setMinHeight(api.groups.length > 0 ? api.minimumHeight : 0);
    };
    update();
    const subscriptions = [
      api.onDidAddGroup(update),
      api.onDidRemoveGroup(update),
      api.onDidLayoutChange(update),
      api.onDidLayoutFromJSON(update),
      api.onDidMaximizedGroupChange(() => {
        const el = scroll.current;
        if (el && api.hasMaximizedGroup()) {
          scrolled.current = el.scrollTop;
        }
        update();
      }),
    ];
    return () => {
      for (const d of subscriptions) d.dispose();
    };
  }, [api]);

  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    el.scrollTop = maximized ? 0 : scrolled.current;
  }, [maximized]);

  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const measure = () => reportDockWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const style = maximized ? undefined : { minHeight };
  return { scroll, style };
}

/**
 * The docking workspace of the views (region "docking"). While the saved workspace loads, a line
 * says so over it and nothing in it can be used. `onReady` gets the dockview api once it
 * exists (tests use it to resize and move panels).
 */
export function DockingArea(p: { onReady?(api: DockviewApi): void }) {
  const [api, setApi] = useState<DockviewApi | null>(null);
  const { t } = useTranslation();
  const loaded = useWorkspaceLoaded(useSessionStore((s) => s.key));
  const hasViews = useWorkspaceStore((s) => s.viewOrder.length > 0);
  useDockSync(api);
  const { scroll, style } = usePanelSizes(api);
  const { onReady } = p;
  return (
    <div className="rde-docking" data-panel="workspace">
      <Still when={!loaded}>
        <div className="rde-docking-scroll" ref={scroll}>
          <div className="rde-docking-canvas" style={style}>
            <DockviewReact
              components={COMPONENTS}
              rightHeaderActionsComponent={MaximizeButton}
              theme={themeDark}
              onReady={(e) => {
                setApi(e.api);
                onReady?.(e.api);
              }}
            />
          </div>
        </div>
      </Still>
      {!loaded && (
        <p className="rde-empty-hint" role="status" data-testid="empty-hint">
          {t("persistence.loading")}
        </p>
      )}
      {loaded && !hasViews && <StartPanel />}
    </div>
  );
}
