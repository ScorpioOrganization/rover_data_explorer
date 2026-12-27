import type { IDockviewHeaderActionsProps } from "dockview-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../ui/IconButton";

/**
 * At the end of a group's tab bar: fills the docking area with the group, and puts it back. Not
 * there while the group is the only one, nor on a floating group (dockview cannot maximize it).
 */
export function MaximizeButton(p: IDockviewHeaderActionsProps) {
  const { t } = useTranslation();
  const { api, containerApi } = p;
  const read = () => ({
    maximized: api.isMaximized(),
    alone: containerApi.groups.length < 2,
  });
  const [state, setState] = useState(read);
  useEffect(() => {
    const update = () =>
      setState({ maximized: api.isMaximized(), alone: containerApi.groups.length < 2 });
    update();
    const subscriptions = [
      containerApi.onDidAddGroup(update),
      containerApi.onDidRemoveGroup(update),
      containerApi.onDidLayoutChange(update),
      containerApi.onDidMaximizedGroupChange(update),
    ];
    return () => {
      for (const d of subscriptions) d.dispose();
    };
  }, [api, containerApi]);

  // The size of the area before maximizing: the area shrinks meanwhile, and restoring into the
  // small one would squeeze the hidden panels to their minimum and lose their proportions.
  const before = useRef<{ width: number; height: number } | null>(null);
  const toggle = () => {
    if (api.isMaximized()) {
      const size = before.current;
      if (size) containerApi.layout(size.width, size.height, true);
      api.exitMaximized();
    } else {
      before.current = { width: containerApi.width, height: containerApi.height };
      api.maximize();
    }
  };

  if (api.location.type !== "grid" || (state.alone && !state.maximized)) return null;
  return (
    <IconButton
      icon={state.maximized ? "restore" : "maximize"}
      size={14}
      label={state.maximized ? t("workspace.view.restore") : t("workspace.view.maximize")}
      onClick={toggle}
    />
  );
}
