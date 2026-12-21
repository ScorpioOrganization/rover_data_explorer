import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { InspectorSection } from "../../app/ui/InspectorSection";
import { Switch } from "../../app/ui/Switch";
import { TextInput } from "../../app/ui/TextInput";
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { InspectorProps } from "../types";
import { ALL_AXES, AXIS_NAME, usedAxes } from "./axes";
import {
  axisLabel,
  axisOf,
  axisRange,
  readStyle,
  showRange,
  trimLabels,
  trimRanges,
  withStyle,
  type AxisRange,
} from "./style";
import "./timeseries.css";

/** Text of a number field: "" for null, a number otherwise; anything else keeps `prev`. */
function parseNumber(text: string, prev: number | null): number | null {
  if (text.trim() === "") return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : prev;
}

/** The Style section of a time series: title, label and range of every axis in use, min/max band. */
export function TimeSeriesStyleInspector({ spec, ctx, onChange }: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const style = readStyle(spec.style);
  const used = usedAxes(spec);
  const units = (axis: number) =>
    [
      ...new Set(
        spec.encodings.y
          .filter((y) => axisOf(style, y.field) === axis)
          .map((y) => ctx.field(y.field)?.unit)
          .filter((u) => !!u),
      ),
    ].join(", ");

  const setLabel = (axis: number, text: string) => {
    const next = ALL_AXES.map((i) => axisLabel(style, i));
    next[axis] = text === "" ? null : text;
    onChange(withStyle(spec, { yLabel: trimLabels(next) }));
  };
  const setRange = (axis: number, end: 0 | 1, text: string) => {
    const next = ALL_AXES.map((i): AxisRange => [...axisRange(style, i)]);
    const range = next[axis] as AxisRange;
    range[end] = parseNumber(text, range[end]);
    onChange(withStyle(spec, { yRange: trimRanges(next) }));
  };

  const rangeInput = (axis: number, end: 0 | 1, label: string) => {
    const value = axisRange(style, axis)[end];
    return (
      <TextInput
        type="number"
        label={label}
        placeholder={t("timeseries.style.auto")}
        value={value === null ? "" : String(value)}
        onChange={(text) => setRange(axis, end, text)}
      />
    );
  };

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
        {(used.length > 0 ? used : [0]).map((axis) => {
          const name = t(AXIS_NAME[axis] ?? "");
          const label = t("timeseries.style.axisLabel", { axis: name });
          return (
            <Fragment key={axis}>
              <label className="rde-ts-style-row">
                <span>{label}</span>
                <TextInput
                  label={label}
                  placeholder={units(axis) || t("timeseries.style.unitPlaceholder")}
                  value={axisLabel(style, axis) ?? ""}
                  onChange={(text) => setLabel(axis, text)}
                />
              </label>
              <div className="rde-ts-style-range">
                {rangeInput(axis, 0, t("timeseries.style.axisMin", { axis: name }))}
                {rangeInput(axis, 1, t("timeseries.style.axisMax", { axis: name }))}
              </div>
            </Fragment>
          );
        })}
        <Switch
          checked={showRange(style)}
          label={t("timeseries.style.showRange")}
          onChange={(on) => onChange(withStyle(spec, { showRange: on }))}
        />
      </div>
    </InspectorSection>
  );
}
