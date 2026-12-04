import {
  DockviewReact,
  themeDark,
  type DockviewApi,
  type IDockviewPanelProps,
  type SerializedDockview,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import { useEffect, useState } from "react";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { EmptyViewHint } from "./EmptyViewHint";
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
  useEffect(() => {
    if (api.title !== title) api.setTitle(title);
  }, [api, title]);
  return <ViewFrame viewId={p.params.viewId} />;
}

const COMPONENTS = { view: ViewPanel };

/**
 * Keeps the dockview layout and the workspace store in step: hydrates from `layout` (on mount and
 * when a workspace is loaded), adds a panel for a view without one (right of the selected view,
 * else at the root), removes the view when its panel closes and a panel when its view is removed,
 * writes the layout back on every change and selects the view of the active panel.
 */
function useDockSync(api: DockviewApi | null): void {
  useEffect(() => {
    if (!api) return;
    const store = useWorkspaceStore;
    // While true, panel events come from our own changes (hydration, sync), not from the user.
    let busy = false;
    // The layout object this hook wrote last; any other new layout in the store is a load.
    let written: unknown = undefined;
    // The layout text right after the last hydration: unchanged since then is not a user change.
    let hydratedText: string | null = null;

    const hydrate = (layout: unknown) => {
      busy = true;
      try {
        if (layout) api.fromJSON(layout as SerializedDockview);
        else api.clear();
      } catch {
        api.clear(); // a layout this version cannot read: start from the views alone
      } finally {
        busy = false;
      }
      hydratedText = JSON.stringify(api.toJSON());
    };

    const syncPanels = () => {
      const { views } = store.getState();
      busy = true;
      try {
        for (const panel of [...api.panels]) if (!(panel.id in views)) api.removePanel(panel);
      } finally {
        busy = false;
      }
      for (const id of Object.keys(views)) {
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
    written = initial;
    syncPanels();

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
        const layout = api.toJSON();
        const text = JSON.stringify(layout);
        if (text === hydratedText) return;
        hydratedText = null;
        if (text === JSON.stringify(store.getState().layout)) return;
        written = layout;
        store.getState().setLayout(layout);
      }),
    ];
    const unsubscribe = store.subscribe((s, prev) => {
      if (s.layout !== prev.layout && s.layout !== written) {
        written = s.layout;
        hydrate(s.layout);
        syncPanels();
      } else if (s.views !== prev.views) {
        syncPanels();
      }
    });
    return () => {
      unsubscribe();
      for (const d of subscriptions) d.dispose();
    };
  }, [api]);
}

/** The docking workspace of the views (region "docking"). */
export function DockingArea() {
  const [api, setApi] = useState<DockviewApi | null>(null);
  const hasViews = useWorkspaceStore((s) => Object.keys(s.views).length > 0);
  useDockSync(api);
  return (
    <div className="rde-docking">
      <DockviewReact components={COMPONENTS} theme={themeDark} onReady={(e) => setApi(e.api)} />
      {!hasViews && <EmptyViewHint />}
    </div>
  );
}
