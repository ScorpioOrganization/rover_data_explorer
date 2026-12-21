// The header of the app: name, open session, Sessions, Templates, Export, Help and New view.
// Menus are filled by feature folders through registerMenuItem (src/app/menus.ts).
import { useTranslation } from "react-i18next";
import { i18nKey } from "../../i18n/keys";
import { useBuilderDialogs } from "../../builder/dialogs";
import type { TourStepId } from "../../help/tourSteps";
import { useMenuItems } from "../menus";
import { SavingOff } from "../persistence/SavingOff";
import { Button, SplitButton } from "../ui";
import { HeaderMenu } from "./HeaderMenu";
import { HelpMenu } from "./HelpMenu";
import type { Route } from "./route";
import { SessionChip } from "./SessionChip";
import "./shell.css";

/** The anchor of the first step of the tour. */
const SESSIONS_ANCHOR = { "data-tour": "sessions" satisfies TourStepId };

/**
 * The header. The session chip, "Saving is off", Export and New view belong to the workspace and are shown only
 * there; `onNavigate` changes the route (the chip and Sessions go to the picker).
 */
export function Header(p: { route: Route; onNavigate(r: Route): void }) {
  const { t } = useTranslation();
  const newViewItems = useMenuItems("newView");
  const items = useMenuItems("templates");
  // a template is bound to a session, so its items need an open one
  const ready = useBuilderDialogs((s) => s.ready);
  // in the workspace a session is open, but its saved workspace still loads
  const why =
    p.route.screen === "workspace"
      ? i18nKey.t("persistence.loading")
      : i18nKey.t("start.needsSession");
  const templates = ready ? items : items.map((i) => ({ ...i, disabled: true, hint: why }));
  // a view added before the saved workspace has loaded would be replaced by it
  const newView = ready
    ? newViewItems
    : newViewItems.map((i) => ({ ...i, disabled: true, hint: why }));
  const exports = useMenuItems("export");
  const toSessions = () => p.onNavigate({ screen: "sessions" });
  const route = p.route;

  const runFirstNewView = () => {
    const first = newView[0];
    if (first && !first.disabled) first.run();
  };

  return (
    <header className="rde-header rde-shell-header" data-testid="app-header">
      <h1>{t("app.title")}</h1>
      {route.screen === "workspace" && <SessionChip sessionKey={route.key} onClick={toSessions} />}
      {route.screen === "workspace" && <SavingOff sessionKey={route.key} />}
      <nav className="rde-header-nav">
        <Button variant="ghost" {...SESSIONS_ANCHOR} onClick={toSessions}>
          {t("app.sessions")}
        </Button>
        <HeaderMenu label={t("app.templates.menu")} items={templates} tour="templates" />
        {route.screen === "workspace" && (
          <HeaderMenu label={t("app.export")} items={exports} tour="export" />
        )}
        <HelpMenu />
      </nav>
      {route.screen === "workspace" && (
        <span className="rde-header-end" data-tour="newview">
          <SplitButton
            label={i18nKey.t("app.newView")}
            onClick={runFirstNewView}
            items={newView}
            disabled={!ready}
          />
        </span>
      )}
    </header>
  );
}
