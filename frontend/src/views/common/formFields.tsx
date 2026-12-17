// Inputs the inspectors of the 2D views share.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TextInput } from "../../app/ui/TextInput";
import { ANY_STEP } from "../../builder/ChipMenu";
import "./formFields.css";

/** The number in `text`, null for an empty or not finite one. */
function parse(text: string): number | null {
  const n = Number(text);
  return text.trim() === "" || !Number.isFinite(n) ? null : n;
}

/** A number input that keeps what is typed and reports only numbers `valid` accepts. */
export function NumberField(p: {
  label: string;
  value: number;
  valid?(n: number): boolean;
  onChange(n: number): void;
}) {
  const [text, setText] = useState(String(p.value));
  const own = parse(text);
  // the value changed elsewhere (undo, another input): show it
  const accepted = own !== null && (p.valid?.(own) ?? true);
  const shown = accepted && own !== p.value ? String(p.value) : text;
  return (
    <TextInput
      type="number"
      step={ANY_STEP}
      inputMode="decimal"
      label={p.label}
      value={shown}
      onChange={(next) => {
        setText(next);
        const n = parse(next);
        if (n !== null && (p.valid?.(n) ?? true)) p.onChange(n);
      }}
    />
  );
}

/**
 * Both ends of the colour range as typed; the range is set when both are numbers in order. `ofTime`:
 * the colour is Time, whose range is in seconds since the session start.
 */
export function ColorRange(p: {
  value: [number, number] | null;
  ofTime?: boolean;
  onChange(range: [number, number] | null): void;
}) {
  const { t } = useTranslation();
  const [ends, setEnds] = useState(() => (p.value ?? ["", ""]).map(String));
  const change = (end: 0 | 1, text: string) => {
    const next = [...ends];
    next[end] = text;
    setEnds(next);
    const [min, max] = next.map(parse);
    const range = min != null && max != null && min < max ? ([min, max] as [number, number]) : null;
    if (range !== null || p.value !== null) p.onChange(range);
  };
  const input = (end: 0 | 1, label: string) => (
    <TextInput
      type="number"
      step={ANY_STEP}
      label={label}
      placeholder={t("common2d.style.auto")}
      value={ends[end] ?? ""}
      onChange={(text) => change(end, text)}
    />
  );
  const [min, max] = ends.map(parse);
  return (
    <>
      <div className="rde-form-inline">
        {input(0, t("common2d.style.color_min"))}
        {input(1, t("common2d.style.color_max"))}
      </div>
      {p.ofTime && <p className="rde-form-hint">{t("common2d.style.color_time")}</p>}
      {min != null && max != null && min >= max && (
        <p className="rde-form-hint">{t("common2d.style.color_order")}</p>
      )}
    </>
  );
}
