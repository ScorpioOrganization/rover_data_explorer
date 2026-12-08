import { useTranslation } from "react-i18next";
import { InspectorSection } from "../../app/ui/InspectorSection";
import { Switch } from "../../app/ui/Switch";
import { TextInput } from "../../app/ui/TextInput";
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { InspectorProps } from "../types";
import { seriesLabel } from "./series";
import { axisOf, readStyle, showRange, withStyle, type AxisRange } from "./style";
import "./timeseries.css";

/** Text of a number field: "" for null, a number otherwise; anything else keeps `prev`. */
function parseNumber(text: string, prev: number | null): number | null {
  if (text.trim() === "") return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : prev;
}

/** The Style section of a time series: title, axis labels and ranges, right axis, min/max band. */
export function TimeSeriesStyleInspector({ spec, ctx, onChange }: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const style = readStyle(spec.style);
  const labels = style.yLabel ?? [null, null];
  const ranges = style.yRange ?? [
    [null, null],
    [null, null],
  ];
  const units = (axis: 0 | 1) =>
    [
      ...new Set(
        spec.encodings.y
          .filter((y) => axisOf(style, y.field) === axis)
          .map((y) => ctx.field(y.field)?.unit)
          .filter((u) => !!u),
      ),
    ].join(", ");

  const setLabel = (axis: 0 | 1, text: string) => {
    const next: [string | null, string | null] = [...labels];
    next[axis] = text === "" ? null : text;
    onChange(withStyle(spec, { yLabel: next }));
  };
  const setRange = (axis: 0 | 1, end: 0 | 1, text: string) => {
    const next: [AxisRange, AxisRange] = [[...ranges[0]], [...ranges[1]]];
    next[axis][end] = parseNumber(text, ranges[axis][end]);
    onChange(withStyle(spec, { yRange: next }));
  };
  const setAxis = (field: string, right: boolean) =>
    onChange(withStyle(spec, { axes: { ...(style.axes ?? {}), [field]: right ? 1 : 0 } }));

  const rangeInput = (axis: 0 | 1, end: 0 | 1, label: string) => (
    <TextInput
      type="number"
      label={label}
      placeholder={t("timeseries.style.auto")}
      value={ranges[axis][end] === null ? "" : String(ranges[axis][end])}
      onChange={(text) => setRange(axis, end, text)}
    />
  );

  return (
    <InspectorSection
      id="timeseries.style"
      title={i18nKey.t("timeseries.style.section")}
      help="inspector.style"
    >
      <div className="rde-ts-style">
        <label className="rde-ts-style-row">
          <span>{t("timeseries.style.title")}</span>
          <TextInput
            label={t("timeseries.style.title")}
            value={spec.title}
            onChange={(title) => onChange({ ...spec, title })}
          />
        </label>
        <label className="rde-ts-style-row">
          <span>{t("timeseries.style.leftLabel")}</span>
          <TextInput
            label={t("timeseries.style.leftLabel")}
            placeholder={units(0) || t("timeseries.style.unitPlaceholder")}
            value={labels[0] ?? ""}
            onChange={(text) => setLabel(0, text)}
          />
        </label>
        <div className="rde-ts-style-range">
          {rangeInput(0, 0, t("timeseries.style.leftMin"))}
          {rangeInput(0, 1, t("timeseries.style.leftMax"))}
        </div>
        <label className="rde-ts-style-row">
          <span>{t("timeseries.style.rightLabel")}</span>
          <TextInput
            label={t("timeseries.style.rightLabel")}
            placeholder={units(1) || t("timeseries.style.unitPlaceholder")}
            value={labels[1] ?? ""}
            onChange={(text) => setLabel(1, text)}
          />
        </label>
        <div className="rde-ts-style-range">
          {rangeInput(1, 0, t("timeseries.style.rightMin"))}
          {rangeInput(1, 1, t("timeseries.style.rightMax"))}
        </div>
        {spec.encodings.y.length > 0 && (
          <div
            className="rde-ts-style-axes"
            role="group"
            aria-label={t("timeseries.style.secondAxis")}
          >
            <span>{t("timeseries.style.secondAxis")}</span>
            {spec.encodings.y.map((y) => (
              <Switch
                key={y.field}
                checked={axisOf(style, y.field) === 1}
                label={t("timeseries.style.secondAxisOf", {
                  field: seriesLabel({ field: y.field, split: null }, ctx),
                })}
                onChange={(right) => setAxis(y.field, right)}
              />
            ))}
          </div>
        )}
        <Switch
          checked={showRange(style)}
          label={t("timeseries.style.showRange")}
          onChange={(on) => onChange(withStyle(spec, { showRange: on }))}
        />
      </div>
    </InspectorSection>
  );
}
