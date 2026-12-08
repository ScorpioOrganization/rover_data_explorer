import { useTranslation } from "react-i18next";
import { InspectorSection } from "../app/ui/InspectorSection";
import { Select, type SelectOption } from "../app/ui/Select";
import { i18nKey } from "../i18n/keys";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import { markOf } from "../views/registry";
import type { MarkId } from "../views/types";
import { registeredMarks } from "./shelfLogic";

/**
 * Mark: a list of the marks of every registered type in MARK_ORDER (M3 marks appear when their
 * types register); choosing one applies it (MarkDef.apply) to the view.
 */
export function MarkSection(p: {
  spec: ViewSpec;
  ctx: SchemaContext;
  onChange(next: ViewSpec): void;
}) {
  const { t } = useTranslation();
  const marks = registeredMarks();
  const current = markOf(p.spec);
  const options: SelectOption<MarkId>[] = marks.map(({ mark }) => ({
    value: mark.id,
    label: t(mark.label),
  }));
  // the mark of a kind whose type is not registered: shown, not offered
  if (!marks.some(({ mark }) => mark.id === current)) {
    options.unshift({ value: current, label: p.spec.kind, disabled: true });
  }
  return (
    <InspectorSection
      id="inspector.mark"
      title={i18nKey.t("inspector.mark.title")}
      help="inspector.mark"
    >
      <Select
        label={t("inspector.mark.label")}
        value={current}
        options={options}
        onChange={(id) => {
          const m = marks.find(({ mark }) => mark.id === id);
          if (m) p.onChange(m.mark.apply(p.spec, p.ctx));
        }}
      />
    </InspectorSection>
  );
}
