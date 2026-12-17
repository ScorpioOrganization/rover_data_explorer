import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Select } from "../../app/ui/Select";
import { TextInput } from "../../app/ui/TextInput";
import { ANY_STEP } from "../../builder/ChipMenu";
import { timeBinOptions, timeBinValue } from "../../builder/TimeChipMenu";
import { isTime } from "../../model/fieldRef";
import type { Encoding } from "../../model/generated/Encoding";
import "./formFields.css";

/**
 * A bin width as typed; empty is automatic (nothing yet when the width is `required`), other text
 * than a number above 0 changes nothing.
 */
function WidthField(p: {
  label: string;
  encoding: Encoding;
  required: boolean;
  onChange(next: Encoding): void;
}) {
  const { t } = useTranslation();
  const { bin } = p.encoding;
  const width = bin && "width" in bin ? bin.width : null;
  const [typed, setTyped] = useState(String(width ?? ""));
  const n = typed.trim() === "" ? null : Number(typed);
  // the width changed elsewhere (undo, the menu of the chip): show it
  const typing = n === null ? p.required : !(n > 0);
  const shown = n !== width && !typing ? String(width ?? "") : typed;
  return (
    <TextInput
      type="number"
      step={ANY_STEP}
      inputMode="decimal"
      label={p.label}
      placeholder={t("common2d.style.auto")}
      value={shown}
      onChange={(text) => {
        setTyped(text);
        const next = Number(text);
        if (text.trim() === "") {
          if (!p.required) p.onChange({ ...p.encoding, bin: null });
        } else if (next > 0) p.onChange({ ...p.encoding, bin: { width: next } });
      }}
    />
  );
}

/** The bin of one axis: a choice of durations for Time, a width for a number. */
export function BinningRow(p: {
  name: string;
  encoding: Encoding;
  /** The view needs this bin: an empty width keeps the last one. */
  required?: boolean;
  onChange(next: Encoding): void;
}) {
  const { t } = useTranslation();
  const { encoding } = p;
  const label = t("common2d.bin_of", { field: p.name });
  return (
    <label className="rde-form-row">
      <span>{label}</span>
      {isTime(encoding.field) ? (
        <Select
          label={label}
          value={timeBinValue(encoding.bin)}
          options={timeBinOptions(encoding.bin, t)}
          onChange={(v) =>
            p.onChange({ ...encoding, bin: v === "none" ? null : { time_ns: Number(v) * 1e9 } })
          }
        />
      ) : (
        <WidthField
          label={label}
          encoding={encoding}
          required={p.required ?? false}
          onChange={p.onChange}
        />
      )}
    </label>
  );
}
