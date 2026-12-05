// The header of the app: name, open session, Sessions, Templates, Export, Help and New view.
// Menus are filled by feature folders through registerMenuItem (src/app/menus.ts).
import { useTranslation } from "react-i18next";
import { i18nKey } from "../../i18n/keys";
import { useMenuItems, type HeaderMenuItem } from "../menus";
import { Button, SplitButton } from "../ui";
import { HeaderMenu } from "./HeaderMenu";
import { HelpMenu } from "./HelpMenu";
import type { Route } from "./route";
import { SessionChip } from "./SessionChip";
import "./shell.css";

/** What the Templates menu shows while no template item is registered (templates are v0.2). */
const TEMPLATES_LATER: HeaderMenuItem = {
  id: "later",
  order: 0,
  label: i18nKey.t("app.templates.later"),
  disabled: true,
  run: () => {},
};

/**
 * The header. The session chip, Export and New view belong to the workspace and are shown only
 * there; `onNavigate` changes the route (the chip and Sessions go to the picker).
 */
export function Header(p: { route: Route; onNavigate(r: Route): void }) {
  const { t } = useTranslation();
  const newView = useMenuItems("newView");
  const templates = useMenuItems("templates");
  const exports = useMenuItems("export");
  const toSessions = () => p.onNavigate({ screen: "sessions" });
  const route = p.route;

  const runFirstNewView = () => {
    const first = newView[0];
    if (first && !first.disabled) first.run();
  };

  return (
    <header className="rde-header rde-shell-header">
      <h1>{t("app.title")}</h1>
      {route.screen === "workspace" && <SessionChip sessionKey={route.key} onClick={toSessions} />}
      <nav className="rde-header-nav">
        <Button variant="ghost" onClick={toSessions}>
          {t("app.sessions")}
        </Button>
        <HeaderMenu
          label={t("app.templates.menu")}
          items={templates.length > 0 ? templates : [TEMPLATES_LATER]}
        />
        {route.screen === "workspace" && <HeaderMenu label={t("app.export")} items={exports} />}
        <HelpMenu />
      </nav>
      {route.screen === "workspace" && (
        <span className="rde-header-end">
          <SplitButton label={i18nKey.t("app.newView")} onClick={runFirstNewView} items={newView} />
        </span>
      )}
    </header>
  );
}
