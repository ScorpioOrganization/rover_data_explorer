// The items of the header's New view menu. M3 registers items with the ids "guided" and
// "template", which replace the disabled placeholders below.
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

/** Registers Empty view (order 0), Guided setup (10) and From template (20); called by register.ts. */
export function registerNewViewItems(): void {
  registerMenuItem("newView", {
    id: "empty",
    order: 0,
    label: i18nKey.t("workspace.newView.empty"),
    icon: "add",
    run: () => void addEmptyView(),
  });
  registerMenuItem("newView", {
    id: "guided",
    order: 10,
    label: i18nKey.t("workspace.newView.guided"),
    disabled: true,
    hint: i18nKey.t("workspace.newView.later"),
    run: () => {},
  });
  registerMenuItem("newView", {
    id: "template",
    order: 20,
    label: i18nKey.t("workspace.newView.template"),
    disabled: true,
    hint: i18nKey.t("workspace.newView.later"),
    run: () => {},
  });
}
