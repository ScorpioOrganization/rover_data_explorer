import { useTranslation } from "react-i18next";
import { useLoadState } from "./loadState";
import "./persistence.css";

/**
 * "Saving is off" in the header for as long as the changes of the session `sessionKey` are not
 * saved. The element is always there, so a screen reader announces the text when it appears.
 */
export function SavingOff({ sessionKey }: { sessionKey: string }) {
  const { t } = useTranslation();
  const off = useLoadState((s) => s.savingOffKey === sessionKey);
  return (
    <span
      role="status"
      className="rde-saving-off"
      title={off ? t("persistence.savingOffHint") : undefined}
    >
      {off && t("persistence.savingOff")}
    </span>
  );
}
