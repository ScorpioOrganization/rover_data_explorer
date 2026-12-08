import { useCallback, useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "../app/stores/sessionStore";
import { Button, Select, TextInput, type SelectOption } from "../app/ui";
import { FieldPicker } from "../datatree/FieldPicker";
import type { CondExpr } from "../model/generated/CondExpr";
import type { CondMode } from "../model/generated/CondMode";
import type { CondOp } from "../model/generated/CondOp";
import type { Condition } from "../model/generated/Condition";
import type { FieldInfo } from "../model/generated/FieldInfo";
import { i18nKey } from "../i18n/keys";
import { isTime } from "../model/fieldRef";
import { MODE_KEYS, OP_KEYS } from "./describe";
import { enumLabels, operatorsFor } from "./operators";
import "./conditions.css";

/** The modes in the order the selects list them. */
export const MODES: readonly CondMode[] = ["highlight", "only", "exclude"];

/** Seconds a `changed` condition marks after each change unless the user says otherwise. */
const DEFAULT_MARK_S = 1;

/** The inputs of the form, as typed. */
interface Draft {
  field: string | null;
  op: CondOp;
  /** Enum ==, != and bool: the chosen label or "true" / "false". */
  choice: string;
  /** Enum in: the checked labels. */
  labels: string[];
  /** Number, Time and text ==, !=: the typed value. */
  text: string;
  /** Text in: one value per line. */
  lines: string;
  /** changed: seconds to mark. */
  mark: string;
  minDuration: string;
  mode: CondMode;
}

type Scalar = number | string | boolean | null;
type CompareValue = Extract<CondExpr, { type: "compare" }>["value"];

function fieldInfo(
  field: string | null,
  lookup: (ref: string) => FieldInfo | undefined,
): FieldInfo | null | undefined {
  if (field === null) return undefined;
  return isTime(field) ? null : lookup(field);
}

/** The label of an enum value given as a label or a number. */
function labelOf(v: Scalar, info: FieldInfo | null | undefined): string {
  if (typeof v === "number") return info?.enum_labels?.find(([n]) => n === v)?.[1] ?? String(v);
  return v === null ? "" : String(v);
}

/** Inputs that hold nothing yet for a field of `info`. */
function freshValues(info: FieldInfo | null | undefined) {
  return {
    choice: info?.ty === "bool" ? "true" : (enumLabels(info)[0] ?? ""),
    labels: [],
    text: "",
    lines: "",
  };
}

function initialDraft(
  initial: Partial<Condition> | undefined,
  lookup: (ref: string) => FieldInfo | undefined,
): Draft {
  const expr = initial?.expr?.type === "compare" ? initial.expr : undefined;
  const field = expr?.field ?? null;
  const info = fieldInfo(field, lookup);
  const ops = info === undefined ? [] : operatorsFor(info);
  const op = expr?.op ?? ops[0] ?? "==";
  const draft: Draft = {
    field,
    op,
    ...freshValues(info),
    mark: String(DEFAULT_MARK_S),
    minDuration:
      initial?.min_duration_s === null || initial?.min_duration_s === undefined
        ? ""
        : String(initial.min_duration_s),
    mode: initial?.mode ?? "highlight",
  };
  if (!expr) return draft;
  const value = expr.value;
  if (op === "changed") {
    if (typeof value === "number") draft.mark = String(value);
  } else if (Array.isArray(value)) {
    const items = value.map((v) => labelOf(v, info));
    if (info?.ty === "enum") draft.labels = items;
    else draft.lines = items.join("\n");
  } else if (info?.ty === "enum" || info?.ty === "bool") {
    if (value !== null) draft.choice = labelOf(value, info);
  } else if (value !== null) {
    draft.text = String(value);
  }
  return draft;
}

/** A finite number from typed text, else null. */
function parseNumber(s: string): number | null {
  if (s.trim() === "") return null;
  const n = Number(s.trim());
  return Number.isFinite(n) ? n : null;
}

/** The value of the expression, or the catalog key of what is wrong. */
function buildValue(d: Draft, info: FieldInfo | null): { value: CompareValue } | { error: string } {
  if (d.op === "changed") {
    if (d.mark.trim() === "") return { value: null };
    const s = parseNumber(d.mark);
    return s !== null && s > 0 ? { value: s } : { error: i18nKey.t("conditions.form.notPositive") };
  }
  if (info === null || info.ty === "float" || info.ty === "int" || info.ty === "uint") {
    const n = parseNumber(d.text);
    return n === null ? { error: i18nKey.t("conditions.form.notNumber") } : { value: n };
  }
  if (info.ty === "bool") return { value: d.choice === "true" };
  if (info.ty === "enum") {
    if (d.op === "in") {
      // in the order of the enum, the labels the field does not know last
      const known = enumLabels(info);
      const labels = [
        ...known.filter((l) => d.labels.includes(l)),
        ...d.labels.filter((l) => !known.includes(l)),
      ];
      return labels.length > 0
        ? { value: labels }
        : { error: i18nKey.t("conditions.form.needLabel") };
    }
    return d.choice !== ""
      ? { value: d.choice }
      : { error: i18nKey.t("conditions.form.needLabel") };
  }
  // text
  if (d.op === "in") {
    const lines = d.lines.split("\n").filter((l) => l !== "");
    return lines.length > 0 ? { value: lines } : { error: i18nKey.t("conditions.form.needLabel") };
  }
  return { value: d.text };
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
  const [error, setError] = useState<string | null>(null);
  const valuesId = useId();
  const minHintId = useId();

  const info = fieldInfo(draft.field, lookup);
  const ops = info === undefined ? [] : operatorsFor(info);
  const update = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  const pickField = (field: string) => {
    const next = fieldInfo(field, lookup);
    const nextOps = next === undefined ? [] : operatorsFor(next);
    setDraft((d) => ({
      ...d,
      field,
      op: nextOps.includes(d.op) ? d.op : (nextOps[0] ?? d.op),
      ...freshValues(next),
    }));
    setError(null);
  };

  const fieldFilter = useCallback(
    (f: FieldInfo | null) => f === null || operatorsFor(f).length > 0,
    [],
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (draft.field === null || info === undefined) {
      setError(i18nKey.t("conditions.form.needField"));
      return;
    }
    const built = buildValue(draft, info);
    if ("error" in built) {
      setError(built.error);
      return;
    }
    let minDuration: number | null = null;
    if (draft.minDuration.trim() !== "") {
      minDuration = parseNumber(draft.minDuration);
      if (minDuration === null || minDuration < 0) {
        setError(i18nKey.t("conditions.form.notNonNegative"));
        return;
      }
    }
    setError(null);
    p.onSubmit({
      id: p.initial?.id ?? crypto.randomUUID(),
      expr: { type: "compare", field: draft.field, op: draft.op, value: built.value },
      min_duration_s: minDuration,
      mode: draft.mode,
      enabled: p.initial?.enabled ?? true,
    });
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
    <form className="rde-cond-form" onSubmit={submit} noValidate>
      <div className="rde-cond-form-row">
        <span className="rde-cond-form-label">{t("conditions.form.field")}</span>
        {draft.field === null ? (
          <span className="rde-cond-muted">{t("conditions.form.noField")}</span>
        ) : isTime(draft.field) ? (
          <span>{t("conditions.time")}</span>
        ) : (
          <span className="rde-mono">{draft.field}</span>
        )}
      </div>
      <FieldPicker value={draft.field} onChange={pickField} allowTime filter={fieldFilter} />
      {info !== undefined && (
        <>
          <div className="rde-cond-form-row">
            <span className="rde-cond-form-label">{t("conditions.form.operator")}</span>
            <Select
              label={t("conditions.form.operator")}
              value={draft.op}
              options={opOptions}
              onChange={(op) => update({ op })}
            />
          </div>
          <ValueInput draft={draft} info={info} update={update} valuesId={valuesId} />
        </>
      )}
      <div className="rde-cond-form-row">
        <span className="rde-cond-form-label">{t("conditions.form.minDuration")}</span>
        <TextInput
          label={t("conditions.form.minDuration")}
          inputMode="decimal"
          value={draft.minDuration}
          onChange={(minDuration) => update({ minDuration })}
          aria-describedby={minHintId}
          className="rde-cond-number"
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
      {error !== null && (
        <p role="alert" className="rde-cond-form-error">
          {t(error)}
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
}) {
  const { t } = useTranslation();
  const { draft, info, update } = p;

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
        <fieldset className="rde-cond-form-labels" aria-labelledby={p.valuesId}>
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
