import { useTranslation } from "react-i18next";
import { TextInput } from "../../../app/ui/TextInput";
import { ViewSizeContext } from "../../../data/useViewData";
import type { ViewSpec } from "../../../model/generated/ViewSpec";
import type { SchemaContext } from "../../../model/schemaContext";
import { getViewType } from "../../../views/registry";

/** Size of the preview in CSS pixels. */
const SIZE = { width: 480, height: 280 };

const ignore = () => {};

/**
 * The view as its type draws it, with the window and the conditions of the workspace. It is inert:
 * a drag or a click in the preview must not zoom the workspace or move the playhead.
 */
export function PreviewStep(p: {
  spec: ViewSpec;
  ctx: SchemaContext;
  title: string;
  onTitle(title: string): void;
}) {
  const { t } = useTranslation();
  const { spec, ctx } = p;
  const type = getViewType(spec.kind);
  return (
    <div className="rde-form">
      <div
        className="rde-wizard-preview"
        style={SIZE}
        data-testid="wizard-preview"
        data-kind={spec.kind}
        inert
      >
        <ViewSizeContext.Provider value={SIZE}>
          {type && <type.Renderer spec={spec} ctx={ctx} {...SIZE} onChange={ignore} />}
        </ViewSizeContext.Provider>
      </div>
      <label className="rde-form-row">
        <span>{t("wizard.title.label")}</span>
        <TextInput
          label={t("wizard.title.label")}
          placeholder={t("wizard.title.auto")}
          value={p.title}
          onChange={p.onTitle}
        />
      </label>
      <p className="rde-form-hint">{t("wizard.later")}</p>
    </div>
  );
}
