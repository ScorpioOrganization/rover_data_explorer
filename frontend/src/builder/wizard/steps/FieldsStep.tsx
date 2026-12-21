import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Chip } from "../../../app/ui/Chip";
import { CutStart } from "../../../app/ui/CutStart";
import { Select } from "../../../app/ui/Select";
import { FieldPicker } from "../../../datatree/FieldPicker";
import { TIME_FIELD, isTime } from "../../../model/fieldRef";
import type { FieldInfo } from "../../../model/generated/FieldInfo";
import { listElementRef, type SchemaContext } from "../../../model/schemaContext";
import { positionTopics } from "../../../views/map2d/defaults";
import { fieldChoices, type WizardAnswers } from "../answers";

/** The goals that draw any number of fields. */
const MANY = new Set(["over_time", "events"]);

/** The fields of the goal, and for a map the topic of the position. */
export function FieldsStep(p: {
  answers: WizardAnswers;
  ctx: SchemaContext;
  onChange(next: WizardAnswers): void;
}) {
  const { t } = useTranslation();
  const { answers, ctx } = p;
  const { goal, fields } = answers;
  const choices = useMemo(() => new Set(fieldChoices(goal, ctx)), [goal, ctx]);
  const filter = useMemo(
    () => (info: FieldInfo | null) =>
      choices.has(info === null ? TIME_FIELD : listElementRef(info.field, ctx)),
    [choices, ctx],
  );
  // a bin width is in the unit of the field it was typed for
  const setFields = (next: string[]) => p.onChange({ ...answers, fields: next, binWidth: null });
  const picker = (value: string | null, pick: (field: string) => void) => (
    <FieldPicker
      value={value}
      allowTime={choices.has(TIME_FIELD)}
      filter={filter}
      onChange={(field) => pick(listElementRef(field, ctx))}
    />
  );

  if (goal === "table") {
    const options = [...choices].map((value) => ({ value, label: value }));
    return (
      <label className="rde-form-row">
        <span>{t("wizard.fields.topic")}</span>
        <Select
          label={t("wizard.fields.topic")}
          value={fields[0] ?? ""}
          options={[
            { value: "", label: t("wizard.fields.topic_none"), disabled: true },
            ...options,
          ]}
          onChange={(entry) => setFields([entry])}
        />
      </label>
    );
  }

  if (goal === "compare") {
    const axes = [t("wizard.fields.x"), t("wizard.fields.y")];
    return (
      <div className="rde-form">
        <p className="rde-form-hint">{t("wizard.fields.compare_hint")}</p>
        <div className="rde-wizard-axes">
          {axes.map((axis, i) => {
            const field = fields[i] ?? "";
            return (
              <div key={axis} role="group" aria-label={axis}>
                <p className="rde-wizard-axis">
                  <span>{axis}</span>{" "}
                  <span className="rde-mono">{isTime(field) ? t("wizard.time") : field}</span>
                </p>
                {picker(field || null, (next) =>
                  setFields([0, 1].map((j) => (j === i ? next : (fields[j] ?? "")))),
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  const many = MANY.has(goal);
  const positions = goal === "over_position" ? positionTopics(ctx) : [];
  return (
    <div className="rde-form">
      <p className="rde-form-hint">
        {many ? t("wizard.fields.many_hint") : t("wizard.fields.one_hint")}
      </p>
      {fields.length === 0 ? (
        <p className="rde-wizard-none">{t("wizard.fields.none")}</p>
      ) : (
        <ul
          className="rde-wizard-chosen"
          aria-label={many ? t("wizard.fields.chosen") : t("wizard.fields.chosen_single")}
        >
          {fields.map((field) => (
            <li key={field}>
              <Chip title={field} onRemove={() => setFields(fields.filter((f) => f !== field))}>
                <CutStart className="rde-mono">{field}</CutStart>
              </Chip>
            </li>
          ))}
        </ul>
      )}
      {picker(many ? null : (fields[0] ?? null), (field) =>
        setFields(many ? [...new Set([...fields, field])] : [field]),
      )}
      {positions.length > 1 && (
        <label className="rde-form-row">
          <span>{t("wizard.fields.position")}</span>
          <Select
            label={t("wizard.fields.position")}
            value={answers.positionEntry ?? positions[0] ?? ""}
            options={positions.map((value) => ({ value, label: value }))}
            onChange={(positionEntry) => p.onChange({ ...answers, positionEntry })}
          />
        </label>
      )}
    </div>
  );
}
