import { useTranslation } from "react-i18next";
import { Select } from "../../../app/ui/Select";
import type { Encoding } from "../../../model/generated/Encoding";
import type { SchemaContext } from "../../../model/schemaContext";
import { isNumeric } from "../../../views/common2d";
import { BinningRow } from "../../../views/common/BinningForm";
import { NumberField } from "../../../views/common/formFields";
import { AGGREGATES } from "../../ChipMenu";
import { DEFAULT_AGGREGATE, DEFAULT_CELL_M, describeAnswers, type WizardAnswers } from "../answers";

/** What the view will show in one sentence, and the few options the goal has. */
export function SummaryStep(p: {
  answers: WizardAnswers;
  ctx: SchemaContext;
  onChange(next: WizardAnswers): void;
}) {
  const { t } = useTranslation();
  const { answers, ctx } = p;
  const set = (patch: Partial<WizardAnswers>) => p.onChange({ ...answers, ...patch });
  const [field = ""] = answers.fields;
  const display = answers.display ?? "heatmap";
  const binned = answers.goal === "distribution" && isNumeric(field, ctx);
  const encoding: Encoding = {
    field,
    aggregate: null,
    bin: answers.binWidth == null ? null : { width: answers.binWidth },
    time_format: null,
    use_stamp: false,
  };
  return (
    <div className="rde-form">
      <p className="rde-wizard-sentence" data-testid="wizard-sentence" aria-live="polite">
        {describeAnswers(answers, ctx, t)}
      </p>
      {answers.goal === "over_position" && (
        <label className="rde-form-row">
          <span>{t("wizard.options.display")}</span>
          <Select
            label={t("wizard.options.display")}
            value={display}
            options={[
              { value: "heatmap", label: t("wizard.options.heatmap") },
              { value: "path", label: t("wizard.options.path") },
            ]}
            onChange={(next) => set({ display: next })}
          />
        </label>
      )}
      {answers.goal === "over_position" && display === "heatmap" && (
        <>
          <label className="rde-form-row">
            <span>{t("wizard.options.aggregate")}</span>
            <Select
              label={t("wizard.options.aggregate")}
              value={answers.aggregate ?? DEFAULT_AGGREGATE}
              options={AGGREGATES.map(([value, key]) => ({ value, label: t(key) }))}
              onChange={(aggregate) => set({ aggregate })}
            />
          </label>
          <label className="rde-form-row">
            <span>{t("wizard.options.cell")}</span>
            <NumberField
              label={t("wizard.options.cell")}
              value={answers.cellSize ?? DEFAULT_CELL_M}
              valid={(n) => n > 0}
              onChange={(cellSize) => set({ cellSize })}
            />
          </label>
        </>
      )}
      {binned && (
        <BinningRow
          name={field}
          encoding={encoding}
          onChange={({ bin }) => set({ binWidth: bin && "width" in bin ? bin.width : null })}
        />
      )}
    </div>
  );
}
