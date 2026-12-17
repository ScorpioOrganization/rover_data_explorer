import { useTranslation } from "react-i18next";
import { useSessionStore } from "../app/stores/sessionStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import { HelpPopover } from "../app/ui/HelpPopover";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import { getViewType } from "../views/registry";
import { AlignSection } from "./AlignSection";
import { ExportSection } from "./ExportSection";
import { MarkSection } from "./MarkSection";
import { ShelvesSection } from "./ShelvesSection";
import { keepAlignValid } from "./shelfLogic";
import { ShowMeSection } from "./ShowMeSection";
import "./builder.css";

export { defaultToleranceText } from "./AlignSection";

/**
 * The inspector region: the sections of the selected view in the order Mark, Shelves, Show me,
 * Align on (only when the view pairs topics; not for events), the type's own Inspector (Style),
 * Export. Without a selected view (or an open session) it says how to start.
 */
export function Inspector() {
  const { t } = useTranslation();
  const spec = useWorkspaceStore((s) =>
    s.selectedViewId === null ? undefined : s.views[s.selectedViewId],
  );
  const ctx = useSessionStore((s) => s.ctx);
  return (
    <div
      role="region"
      aria-label={t("inspector.region")}
      className="rde-inspector"
      data-panel="inspector"
    >
      <header className="rde-inspector-title">
        <h2>{t("inspector.region")}</h2>
        <HelpPopover topic="panel.inspector" />
      </header>
      {spec && ctx ? (
        <Sections key={spec.id} spec={spec} ctx={ctx} />
      ) : (
        <p className="rde-inspector-empty">{t("inspector.empty")}</p>
      )}
    </div>
  );
}

function Sections({ spec, ctx }: { spec: ViewSpec; ctx: SchemaContext }) {
  const { t } = useTranslation();
  const type = getViewType(spec.kind);
  // every edit (shelves, chips, mark, show me) keeps align on the view's own topics and the
  // style of the (new) kind free of removed fields
  const onChange = (next: ViewSpec) =>
    useWorkspaceStore.getState().updateView(spec.id, () => {
      const kept = getViewType(next.kind)?.keepStyleValid?.(next, ctx) ?? next;
      return keepAlignValid(kept, ctx);
    });
  const props = { spec, ctx, onChange };
  const Style = type?.Inspector;
  return (
    <>
      {!type && (
        <p className="rde-inspector-empty">{t("views.unknownKind", { kind: spec.kind })}</p>
      )}
      <MarkSection {...props} />
      <ShelvesSection {...props} />
      <ShowMeSection {...props} />
      <AlignSection {...props} />
      {Style && <Style {...props} />}
      <ExportSection spec={spec} />
    </>
  );
}
