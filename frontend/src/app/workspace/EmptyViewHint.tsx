import { useTranslation } from "react-i18next";
import { Button } from "../ui/Button";
import { Icon } from "../ui/icons";
import { addEmptyView } from "./newView";

/** Shown by the docking area while the workspace has no views. */
export function EmptyViewHint() {
  const { t } = useTranslation();
  return (
    <div className="rde-empty-hint">
      <p>{t("workspace.emptyHint")}</p>
      <Button variant="primary" onClick={() => addEmptyView()}>
        <Icon name="add" />
        {t("workspace.newView.button")}
      </Button>
    </div>
  );
}
