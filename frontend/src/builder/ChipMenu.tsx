import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Select, type SelectOption } from "../app/ui/Select";
import { Switch } from "../app/ui/Switch";
import { TextInput } from "../app/ui/TextInput";
import { i18nKey } from "../i18n/keys";
import type { Aggregate } from "../model/generated/Aggregate";
import type { Encoding } from "../model/generated/Encoding";
import type { ShelfDef } from "../views/types";

/** step of the number inputs: any decimal is valid (the browser default step is 1). */
export const ANY_STEP = "any";

/** Column types whose values can be binned by a width. */
export const NUMERIC_BIN_TYPES = new Set(["float", "int", "uint"]);

/** The aggregations in menu order with their i18n keys. */
export const AGGREGATES: [Aggregate, string][] = [
  ["mean", i18nKey.t("shelves.aggregate.mean")],
  ["min", i18nKey.t("shelves.aggregate.min")],
  ["max", i18nKey.t("shelves.aggregate.max")],
  ["count", i18nKey.t("shelves.aggregate.count")],
  ["median", i18nKey.t("shelves.aggregate.median")],
  ["sum", i18nKey.t("shelves.aggregate.sum")],
  ["first", i18nKey.t("shelves.aggregate.first")],
  ["last", i18nKey.t("shelves.aggregate.last")],
];

/** The "Use header stamp" switch of a chip menu. */
export function StampSwitch(p: { encoding: Encoding; onChange(next: Encoding): void }) {
  const { t } = useTranslation();
  return (
    <Switch
      checked={p.encoding.use_stamp}
      label={t("shelves.useStamp")}
      onChange={(use_stamp) => p.onChange({ ...p.encoding, use_stamp })}
    />
  );
}

/** The Y axis of a chip: the axis it is on and those it can move to (names are i18n keys). */
export interface ChipAxis {
  value: number;
  choices: { axis: number; name: string }[];
  onChange(axis: number): void;
}

/** Text of a bin width: "" without a width bin. */
function widthText(e: Encoding): string {
  return e.bin && "width" in e.bin ? String(e.bin.width) : "";
}

/**
 * The menu of a field chip (not Time): aggregation when the shelf aggregates, a bin width for a
 * number field when the shelf bins (empty: no bin), the Y axis with `axis`, and the header stamp
 * switch with `stamp`.
 */
export function ChipMenu(p: {
  encoding: Encoding;
  shelf: ShelfDef | undefined;
  numeric: boolean;
  stamp: boolean;
  axis?: ChipAxis;
  onChange(next: Encoding): void;
}) {
  const { t } = useTranslation();
  const e = p.encoding;
  const [width, setWidth] = useState(() => widthText(e));

  const aggregateOptions: SelectOption<Aggregate | "none">[] = [
    { value: "none", label: t("shelves.aggregate.none") },
    ...AGGREGATES.map(([value, key]) => ({ value, label: t(key) })),
  ];

  const changeWidth = (text: string) => {
    setWidth(text);
    if (text.trim() === "") {
      p.onChange({ ...e, bin: null });
      return;
    }
    const n = Number(text);
    // a width that is not a positive number is not taken (the text stays for editing)
    if (Number.isFinite(n) && n > 0) p.onChange({ ...e, bin: { width: n } });
  };

  return (
    <div className="rde-chip-menu-body">
      {p.shelf?.aggregate && (
        <label className="rde-chip-menu-row">
          <span>{t("shelves.aggregate.label")}</span>
          <Select
            label={t("shelves.aggregate.label")}
            value={e.aggregate ?? "none"}
            options={aggregateOptions}
            onChange={(v) => p.onChange({ ...e, aggregate: v === "none" ? null : v })}
          />
        </label>
      )}
      {p.shelf?.bin && p.numeric && (
        <label className="rde-chip-menu-row">
          <span>{t("shelves.bin.width")}</span>
          <TextInput
            type="number"
            min={0}
            step={ANY_STEP}
            inputMode="decimal"
            label={t("shelves.bin.width")}
            placeholder={t("shelves.bin.none")}
            value={width}
            onChange={changeWidth}
          />
        </label>
      )}
      {p.axis && (
        <label className="rde-chip-menu-row">
          <span>{t("shelves.axis")}</span>
          <Select
            label={t("shelves.axis")}
            value={String(p.axis.value)}
            options={p.axis.choices.map((c) => ({ value: String(c.axis), label: t(c.name) }))}
            onChange={(axis) => p.axis?.onChange(Number(axis))}
          />
        </label>
      )}
      {p.stamp && <StampSwitch encoding={e} onChange={p.onChange} />}
    </div>
  );
}
