import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../app/ui/Button";
import { InspectorSection } from "../app/ui/InspectorSection";
import { i18nKey } from "../i18n/keys";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { runExporter } from "../views/exporters";
import { getViewType } from "../views/registry";
import type { Exporter } from "../views/types";

/**
 * Export: one button per exporter of the view's type. runExporter shows a failure (the server's
 * error code through errorText) in a toast; a button is disabled while its export runs.
 */
export function ExportSection(p: { spec: ViewSpec }) {
  const { t } = useTranslation();
  const [running, setRunning] = useState<Exporter<ViewSpec>["id"] | null>(null);
  const type = getViewType(p.spec.kind);
  const exporters = type?.exporters ?? [];
  const nothing = type?.nothingShown?.(p.spec) === true;
  const run = async (id: Exporter<ViewSpec>["id"]) => {
    setRunning(id);
    try {
      await runExporter(p.spec.id, id);
    } finally {
      setRunning(null);
    }
  };
  return (
    <InspectorSection
      id="inspector.export"
      title={i18nKey.t("inspector.export.title")}
      help="inspector.export"
    >
      <div className="rde-export-buttons">
        {exporters.map((e) => (
          <Button key={e.id} disabled={nothing || running === e.id} onClick={() => void run(e.id)}>
            {t(e.label)}
          </Button>
        ))}
        {nothing && <p className="rde-align-note">{t("views.export.nothingShown")}</p>}
        {exporters.length === 0 && <p className="rde-align-note">{t("inspector.export.none")}</p>}
      </div>
    </InspectorSection>
  );
}
