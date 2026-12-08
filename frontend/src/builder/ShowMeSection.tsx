import { useTranslation } from "react-i18next";
import { IconButton } from "../app/ui/IconButton";
import { InspectorSection } from "../app/ui/InspectorSection";
import { i18nKey } from "../i18n/keys";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import { markOf } from "../views/registry";
import { registeredMarks } from "./shelfLogic";

/**
 * Show me: one button per registered mark in MARK_ORDER, enabled when the mark accepts the
 * fields on the shelves; a click applies the mark. The current mark is shown as pressed.
 */
export function ShowMeSection(p: {
  spec: ViewSpec;
  ctx: SchemaContext;
  onChange(next: ViewSpec): void;
}) {
  const { t } = useTranslation();
  const current = markOf(p.spec);
  return (
    <InspectorSection
      id="inspector.showme"
      title={i18nKey.t("inspector.showme.title")}
      help="inspector.showme"
    >
      <div role="toolbar" aria-label={t("inspector.showme.title")} className="rde-showme">
        {registeredMarks().map(({ mark }) => {
          const active = mark.id === current;
          return (
            <IconButton
              key={mark.id}
              icon={mark.icon}
              label={t(mark.label)}
              size={20}
              active={active}
              aria-pressed={active}
              disabled={!mark.accepts(p.spec.encodings, p.ctx)}
              onClick={() => {
                if (!active) p.onChange(mark.apply(p.spec, p.ctx));
              }}
            />
          );
        })}
      </div>
    </InspectorSection>
  );
}
