import { useCallback, useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "../app/stores/sessionStore";
import { Button, CutStart, Select, TextInput, type SelectOption } from "../app/ui";
import { FieldPicker } from "../datatree/FieldPicker";
import type { CondMode } from "../model/generated/CondMode";
import type { CondOp } from "../model/generated/CondOp";
import type { Condition } from "../model/generated/Condition";
import type { FieldInfo } from "../model/generated/FieldInfo";
import { isTime } from "../model/fieldRef";
import type { SchemaContext } from "../model/schemaContext";
import { MODE_KEYS, MODES, OP_KEYS } from "./describe";
import {
  buildCondition,
  fieldInfoOf,
  freshValues,
  initialDraft,
  problemError,
  type Draft,
  type DraftError,
} from "./draft";
import { conditionProblem, enumLabels, operatorsFor } from "./operators";
import "./conditions.css";
import { newId } from "../model/ids";

/** Accessibility attributes of an input that `error` may belong to. */
function invalidProps(
  error: DraftError | null,
  target: DraftError["target"],
  errorId: string,
  describedBy?: string,
) {
  const invalid = error !== null && error.target === target;
  const ids = [describedBy, invalid ? errorId : undefined].filter(Boolean).join(" ");
  return {
    "aria-invalid": invalid ? true : undefined,
    "aria-describedby": ids === "" ? undefined : ids,
  };
}

/** The error an edited condition has in this session already, shown when the form opens. */
function initialError(
  initial: Partial<Condition> | undefined,
  ctx: SchemaContext | null,
): DraftError | null {
  if (!ctx || initial?.expr?.type !== "compare") return null;
  const c: Condition = {
    id: "",
    expr: initial.expr,
    min_duration_s: initial.min_duration_s ?? null,
    mode: "highlight",
    enabled: true,
  };
  const code = conditionProblem(c, ctx);
  return code === null ? null : problemError(code);
}

/**
 * The form of a new or edited condition: field (Time allowed), operator, value as the field type
 * needs it, minimum duration, mode. Enum values are stored by label. A new condition gets a new
 * id and is enabled; an edited one keeps its id and enabled state.
 */
export function ConditionForm(p: {
  initial?: Partial<Condition>;
  onSubmit(c: Condition): void;
  onCancel(): void;
}) {
  const { t } = useTranslation();
  const ctx = useSessionStore((s) => s.ctx);
  const lookup = useCallback((ref: string) => ctx?.field(ref), [ctx]);
  const [draft, setDraft] = useState<Draft>(() => initialDraft(p.initial, lookup));
  const [error, setError] = useState<DraftError | null>(() => initialError(p.initial, ctx));
  const valuesId = useId();
  const minHintId = useId();
  const errorId = useId();
  const swapId = useId();
  // the operator a newly picked field did not take, and the one used instead
  const [swapped, setSwapped] = useState<{ from: CondOp; to: CondOp } | null>(null);

  const info = fieldInfoOf(draft.field, lookup);
  const ops = info === undefined ? [] : operatorsFor(info);
  // any edit clears the error of the last Save (it may be fixed now) and an operator choice the
  // swap hint
  const update = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setError(null);
    if (patch.op !== undefined) setSwapped(null);
  };

  const pickField = (field: string) => {
    const next = fieldInfoOf(field, lookup);
    const nextOps = next === undefined ? [] : operatorsFor(next);
    const op = nextOps.includes(draft.op) ? draft.op : (nextOps[0] ?? draft.op);
    // a swap is only news when a field was chosen before (the operator was picked for it)
    setSwapped(draft.field !== null && op !== draft.op ? { from: draft.op, to: op } : null);
    setDraft((d) => ({ ...d, field, op, ...freshValues(next) }));
    setError(null);
  };

  const fieldFilter = useCallback(
    (f: FieldInfo | null) => f === null || operatorsFor(f).length > 0,
    [],
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const result = buildCondition(draft, ctx, {
      id: p.initial?.id ?? newId(),
      enabled: p.initial?.enabled ?? true,
    });
    if ("error" in result) {
      setError(result.error);
      return;
    }
    setError(null);
    p.onSubmit(result.condition);
  };

  const opOptions: SelectOption<CondOp>[] = ops.map((op) => ({
    value: op,
    label: t(OP_KEYS[op]),
  }));
  const modeOptions: SelectOption<CondMode>[] = MODES.map((m) => ({
    value: m,
    label: t(MODE_KEYS[m]),
  }));

  return (
    <form className="rde-cond-form" data-testid="condition-form" onSubmit={submit} noValidate>
      <div className="rde-cond-form-row">
        <span className="rde-cond-form-label">{t("conditions.form.field")}</span>
        {draft.field === null ? (
          <span className="rde-cond-muted">{t("conditions.form.noField")}</span>
        ) : isTime(draft.field) ? (
          <span>{t("conditions.time")}</span>
        ) : (
          <span className="rde-cond-form-field" title={draft.field}>
            <CutStart className="rde-mono">{draft.field}</CutStart>
          </span>
        )}
      </div>
      <FieldPicker
        value={draft.field}
        onChange={pickField}
        allowTime
        filter={fieldFilter}
        describedBy={error?.target === "field" ? errorId : undefined}
        invalid={error?.target === "field"}
      />
      {info !== undefined && (
        <>
          <div className="rde-cond-form-row">
            <span className="rde-cond-form-label">{t("conditions.form.operator")}</span>
            <Select
              label={t("conditions.form.operator")}
              value={draft.op}
              options={opOptions}
              onChange={(op) => update({ op })}
              describedBy={swapped ? swapId : undefined}
            />
          </div>
          <ValueInput
            draft={draft}
            info={info}
            update={update}
            valuesId={valuesId}
            a11y={invalidProps(error, "value", errorId)}
          />
        </>
      )}
      <div className="rde-cond-form-row">
        <span className="rde-cond-form-label">{t("conditions.form.minDuration")}</span>
        <TextInput
          label={t("conditions.form.minDuration")}
          inputMode="decimal"
          value={draft.minDuration}
          onChange={(minDuration) => update({ minDuration })}
          className="rde-cond-number"
          {...invalidProps(error, "minDuration", errorId, minHintId)}
        />
        <span id={minHintId} className="rde-cond-muted">
          {t("conditions.form.minDurationHint")}
        </span>
      </div>
      <div className="rde-cond-form-row">
        <span className="rde-cond-form-label">{t("conditions.form.mode")}</span>
        <Select
          label={t("conditions.form.mode")}
          value={draft.mode}
          options={modeOptions}
          onChange={(mode) => update({ mode })}
        />
      </div>
      {/* mounted empty, so a screen reader announces the hint when it is filled */}
      <p id={swapId} role="status" className="rde-cond-muted">
        {swapped !== null &&
          t("conditions.form.operatorSwapped", {
            from: t(OP_KEYS[swapped.from]),
            to: t(OP_KEYS[swapped.to]),
          })}
      </p>
      {error !== null && (
        <p id={errorId} role="alert" className="rde-cond-form-error">
          {t(error.key)}
        </p>
      )}
      <div className="rde-cond-form-actions">
        <Button onClick={p.onCancel}>{t("conditions.form.cancel")}</Button>
        <Button type="submit" variant="primary">
          {p.initial?.id !== undefined ? t("conditions.form.save") : t("conditions.form.add")}
        </Button>
      </div>
    </form>
  );
}

/** The value inputs for the field type and operator of the draft. */
function ValueInput(p: {
  draft: Draft;
  info: FieldInfo | null;
  update(patch: Partial<Draft>): void;
  valuesId: string;
  /** aria-invalid and aria-describedby of the value input. */
  a11y: ReturnType<typeof invalidProps>;
}) {
  const { t } = useTranslation();
  const { draft, info, update, a11y } = p;

  if (draft.op === "changed") {
    return (
      <div className="rde-cond-form-row">
        <span className="rde-cond-form-label">{t("conditions.form.mark")}</span>
        <TextInput
          label={t("conditions.form.mark")}
          inputMode="decimal"
          value={draft.mark}
          onChange={(mark) => update({ mark })}
          className="rde-cond-number"
          {...a11y}
        />
        <span className="rde-cond-unit">{t("conditions.unitSeconds")}</span>
      </div>
    );
  }

  if (info !== null && info.ty === "enum") {
    const known = enumLabels(info);
    if (draft.op === "in") {
      const all = [...known, ...draft.labels.filter((l) => !known.includes(l))];
      const toggle = (label: string, on: boolean) =>
        update({
          labels: on ? [...draft.labels, label] : draft.labels.filter((l) => l !== label),
        });
      return (
        <fieldset className="rde-cond-form-labels" aria-labelledby={p.valuesId} {...a11y}>
          <legend id={p.valuesId} className="rde-cond-form-label">
            {t("conditions.form.values")}
          </legend>
          {all.map((label) => (
            <label key={label} className="rde-cond-form-check">
              <input
                type="checkbox"
                checked={draft.labels.includes(label)}
                onChange={(e) => toggle(label, e.target.checked)}
              />
              <span className="rde-mono">{label}</span>
            </label>
          ))}
        </fieldset>
      );
    }
    // a label of an imported condition that this session's field does not have stays visible
    const options: SelectOption<string>[] = known.map((l) => ({ value: l, label: l }));
    if (draft.choice !== "" && !known.includes(draft.choice)) {
      options.unshift({ value: draft.choice, label: draft.choice, disabled: true });
    }
    return (
      <div className="rde-cond-form-row">
        <span className="rde-cond-form-label">{t("conditions.form.value")}</span>
        <Select
          label={t("conditions.form.value")}
          value={draft.choice}
          options={options}
          onChange={(choice) => update({ choice })}
          className="rde-mono"
          describedBy={a11y["aria-describedby"]}
          invalid={a11y["aria-invalid"]}
        />
      </div>
    );
  }

  if (info !== null && info.ty === "bool") {
    const options: SelectOption<string>[] = [
      { value: "true", label: t("conditions.form.true") },
      { value: "false", label: t("conditions.form.false") },
    ];
    return (
      <div className="rde-cond-form-row">
        <span className="rde-cond-form-label">{t("conditions.form.value")}</span>
        <Select
          label={t("conditions.form.value")}
          value={draft.choice}
          options={options}
          onChange={(choice) => update({ choice })}
          describedBy={a11y["aria-describedby"]}
          invalid={a11y["aria-invalid"]}
        />
      </div>
    );
  }

  if (info !== null && info.ty === "text") {
    if (draft.op === "in") {
      return (
        <div className="rde-cond-form-row">
          <span className="rde-cond-form-label">{t("conditions.form.textValues")}</span>
          <textarea
            className="rde-input rde-mono rde-cond-form-lines"
            aria-label={t("conditions.form.textValues")}
            rows={3}
            value={draft.lines}
            onChange={(e) => update({ lines: e.target.value })}
            {...a11y}
          />
        </div>
      );
    }
    return (
      <div className="rde-cond-form-row">
        <span className="rde-cond-form-label">{t("conditions.form.value")}</span>
        <TextInput
          label={t("conditions.form.value")}
          mono
          value={draft.text}
          onChange={(text) => update({ text })}
          {...a11y}
        />
      </div>
    );
  }

  // numbers and Time
  const unit = info === null ? t("conditions.unitSeconds") : info.unit;
  return (
    <div className="rde-cond-form-row">
      <span className="rde-cond-form-label">{t("conditions.form.value")}</span>
      <TextInput
        label={t("conditions.form.value")}
        inputMode="decimal"
        mono
        value={draft.text}
        onChange={(text) => update({ text })}
        className="rde-cond-number"
        {...a11y}
      />
      {unit !== null && unit !== "" && (
        <span className="rde-cond-unit" data-testid="condition-unit">
          {unit}
        </span>
      )}
      {info === null && <span className="rde-cond-muted">{t("conditions.form.timeHint")}</span>}
    </div>
  );
}
