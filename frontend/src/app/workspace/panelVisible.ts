// Whether the panel of a view can be seen. dockview takes the panel behind another tab out of the
// page but keeps its component mounted, so a view that holds much memory asks here and gives it
// back while nobody sees it.
import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import type { IDockviewPanelProps } from "dockview-react";

/** Set by the docking area; true for a view outside of it. */
export const PanelVisibleContext = createContext(true);

/** Whether the view this component belongs to can be seen. */
export const usePanelVisible = () => useContext(PanelVisibleContext);

/** Follows a dockview panel: false while another tab of its group is in front. */
export function useIsVisible(api: IDockviewPanelProps["api"]): boolean {
  const subscribe = useCallback(
    (changed: () => void) => {
      const subscription = api.onDidVisibilityChange(changed);
      return () => subscription.dispose();
    },
    [api],
  );
  return useSyncExternalStore(subscribe, () => api.isVisible);
}
