import { InspectorSection } from "../app/ui/InspectorSection";
import { i18nKey } from "../i18n/keys";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import { Shelf } from "./Shelf";
import { SHELF_ORDER } from "./shelfLogic";

/** Shelves: all seven shelves, those the mark does not use dimmed. */
export function ShelvesSection(p: {
  spec: ViewSpec;
  ctx: SchemaContext;
  onChange(next: ViewSpec): void;
}) {
  return (
    <InspectorSection
      id="inspector.shelves"
      title={i18nKey.t("inspector.shelves.title")}
      help="panel.inspector"
    >
      <div className="rde-shelves">
        {SHELF_ORDER.map((id) => (
          <Shelf key={id} id={id} spec={p.spec} ctx={p.ctx} onChange={p.onChange} />
        ))}
      </div>
    </InspectorSection>
  );
}
