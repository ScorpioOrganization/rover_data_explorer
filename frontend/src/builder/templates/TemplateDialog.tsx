import { useTranslation } from "react-i18next";
import { useSessionStore } from "../../app/stores/sessionStore";
import { Dialog } from "../../app/ui/Dialog";
import { HelpPopover } from "../../app/ui/HelpPopover";
import { TemplateList } from "./TemplateList";

/** From template: the templates of the server with what each shows of the open session. */
export function TemplateDialog(p: { open: boolean; onClose(): void }) {
  const { t } = useTranslation();
  const key = useSessionStore((s) => s.key);
  if (!p.open || key === null) return null;
  return (
    <Dialog open onClose={p.onClose} title={t("template_dialog.title")} className="rde-templates">
      <div className="rde-templates-intro">
        <span>{t("template_dialog.intro")}</span>
        <HelpPopover topic="builder.templates" />
      </div>
      <TemplateList key={key} sessionKey={key} onApplied={p.onClose} />
    </Dialog>
  );
}
