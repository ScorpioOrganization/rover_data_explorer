// The first item of the header's New view menu, which is also what its main part does.
import { i18nKey } from "../../i18n/keys";
import { emptyViewSpec } from "../../model/viewSpec";
import { registerMenuItem } from "../menus";
import { useWorkspaceStore } from "../stores/workspaceStore";

/** Adds a view without fields and selects it. */
export function addEmptyView(): string {
  const ws = useWorkspaceStore.getState();
  const id = ws.addView(emptyViewSpec());
  ws.selectView(id);
  return id;
}

/** Registers Empty view (order 0); src/help/register.ts adds Guided setup and From template. */
export function registerNewViewItems(): void {
  registerMenuItem("newView", {
    id: "empty",
    order: 0,
    label: i18nKey.t("workspace.newView.empty"),
    icon: "add",
    run: () => void addEmptyView(),
  });
}
