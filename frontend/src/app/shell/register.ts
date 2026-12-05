// The items of the Help menu that the shell owns (imported by src/app/plugins.ts). M3 adds the
// tour and the help sheet to the same menu.
import { i18nKey } from "../../i18n/keys";
import { registerMenuItem } from "../menus";
import { openHelpDialog } from "./HelpMenu";

registerMenuItem("help", {
  id: "shortcuts",
  order: 50,
  label: i18nKey.t("app.help.shortcuts"),
  run: () => openHelpDialog("shortcuts"),
});
registerMenuItem("help", {
  id: "about",
  order: 100,
  label: i18nKey.t("app.help.about"),
  run: () => openHelpDialog("about"),
});
