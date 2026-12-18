import { useTranslation } from "react-i18next";
import { openBuilderDialog } from "../../builder/dialogs";
import { TemplateList } from "../../builder/templates/TemplateList";
import { useHelpStore } from "../../help/store";
import { useWorkspaceLoaded } from "../persistence/loadState";
import { workspaceSavingOff } from "../persistence/useWorkspacePersistence";
import { useSessionStore } from "../stores/sessionStore";
import { Button } from "../ui/Button";
import { HelpPopover } from "../ui/HelpPopover";
import { Icon } from "../ui/icons";
import { addEmptyView } from "./newView";

/**
 * Ways to start, shown by the docking area while the workspace has no views: the templates with
 * what they show of this session, guided setup, an empty view, the tour. Nothing is shown before
 * the saved workspace has loaded, it may have views.
 */
export function StartPanel() {
  const key = useSessionStore((s) => s.key);
  return key === null ? null : <Start key={key} sessionKey={key} />;
}

function Start({ sessionKey }: { sessionKey: string }) {
  const { t } = useTranslation();
  if (!useWorkspaceLoaded(sessionKey)) return null;
  return (
    <div className="rde-empty-hint" data-testid="empty-hint">
      <div className="rde-start" data-testid="start-panel">
        <div className="rde-start-header">
          <p>{t("workspace.emptyHint")}</p>
          <HelpPopover topic="panel.workspace" />
        </div>
        {workspaceSavingOff(sessionKey) && <p role="status">{t("start.savingOff")}</p>}
        <div className="rde-start-actions">
          <Button variant="primary" onClick={() => openBuilderDialog("guided")}>
            {t("start.menu.guided")}
          </Button>
          <Button onClick={() => addEmptyView()}>
            <Icon name="add" />
            {t("workspace.newView.empty")}
          </Button>
          <Button onClick={() => useHelpStore.getState().startTour()}>{t("start.tour")}</Button>
        </div>
        <div className="rde-start-header">
          <h2>{t("start.templates")}</h2>
          <HelpPopover topic="builder.templates" />
        </div>
        <TemplateList sessionKey={sessionKey} brief />
      </div>
    </div>
  );
}
