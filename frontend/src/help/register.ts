// Menu items of the guided setup, the templates and the help (imported by src/app/plugins.ts).
import { registerMenuItem } from "../app/menus";
import { startTourWithSession } from "../app/sample";
import { openBuilderDialog } from "../builder/dialogs";
import { i18nKey } from "../i18n/keys";
import { useHelpStore } from "./store";

registerMenuItem("newView", {
  id: "guided",
  order: 10,
  label: i18nKey.t("start.menu.guided"),
  run: () => openBuilderDialog("guided"),
});
registerMenuItem("newView", {
  id: "template",
  order: 20,
  label: i18nKey.t("start.menu.template"),
  run: () => openBuilderDialog("template"),
});
// the header disables this one while no session is open
registerMenuItem("templates", {
  id: "template",
  order: 0,
  label: i18nKey.t("start.menu.template"),
  run: () => openBuilderDialog("template"),
});
registerMenuItem("help", {
  id: "sheet",
  order: 10,
  label: i18nKey.t("start.menu.help"),
  run: () => useHelpStore.getState().openSheet(),
});
registerMenuItem("help", {
  id: "tour",
  order: 20,
  label: i18nKey.t("start.menu.tour"),
  run: () => void startTourWithSession(),
});
