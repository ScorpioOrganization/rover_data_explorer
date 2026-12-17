// The ECharts axis of a field, for the views whose X and Y may be any field or Time.
import type { themeColors } from "../../app/ui/themeColors";
import { isTime } from "../../model/fieldRef";
import type { Encoding } from "../../model/generated/Encoding";
import type { SchemaContext } from "../../model/schemaContext";
import { effectiveTimeFormat, formatTime, type TimeMode } from "../../model/time";
import { formatNumber } from "../timeseries/format";
import { boolText, isState, unitOf } from "./values";

/** How the timeline shows times, for encodings without a format of their own. */
export interface TimeDisplay {
  utc: boolean;
  mode: TimeMode;
}

/** A value of `field` on its axis: Time in ms (the unit of an ECharts time axis). */
export const axisValue = (field: string | undefined, v: number) =>
  field !== undefined && isTime(field) ? v / 1e6 : v;

/** The name of a state on an axis tick, "" between two states. */
function stateText(v: number, field: string, ctx: SchemaContext): string {
  if (!Number.isInteger(v)) return "";
  const info = ctx.field(field);
  if (info?.ty === "bool") return v === 0 || v === 1 ? boolText(v === 1) : "";
  return info?.enum_labels?.find(([code]) => code === v)?.[1] ?? formatNumber(v);
}

interface Extent {
  min: number;
  max: number;
}

/**
 * The axis of an encoding: Time as a time axis with the format of the encoding or the timeline, an
 * enum or a bool with its names at whole numbers, else numbers (zero only when the data is near
 * it). Set `useUTC` of the option to `time.utc`, it places the ticks of a time axis.
 */
export function fieldAxis(a: {
  encoding: Encoding | null | undefined;
  ctx: SchemaContext;
  colors: ReturnType<typeof themeColors>;
  time: TimeDisplay;
  nameGap: number;
}) {
  const { encoding, ctx, colors, time } = a;
  const field = encoding?.field;
  const unit = unitOf(field, ctx);
  const name = field === undefined ? "" : (ctx.field(field)?.label ?? field);
  const common = {
    name: unit ? `${name} (${unit})` : name,
    nameLocation: "middle" as const,
    nameGap: a.nameGap,
    nameTextStyle: { color: colors.text },
    axisLine: { show: true, onZero: false, lineStyle: { color: colors.border } },
    splitLine: { show: true, lineStyle: { color: colors.border, opacity: 0.3 } },
  };
  const axisLabel = (formatter: (v: number) => string) => ({
    color: colors.text,
    hideOverlap: true,
    formatter,
  });
  if (field !== undefined && isTime(field)) {
    const format = effectiveTimeFormat(encoding, time.mode);
    return {
      ...common,
      name: "",
      type: "time" as const,
      axisLabel: axisLabel((ms) => formatTime(ms * 1e6, format, ctx.startNs, time.utc)),
    };
  }
  if (field !== undefined && isState(field, ctx)) {
    return {
      ...common,
      type: "value" as const,
      minInterval: 1,
      // half a state of space around the first and the last one; cells have it already
      min: (v: Extent) => Math.ceil(v.min) - 0.5,
      max: (v: Extent) => Math.floor(v.max) + 0.5,
      axisLabel: axisLabel((v) => stateText(v, field, ctx)),
    };
  }
  return {
    ...common,
    type: "value" as const,
    scale: true,
    axisLabel: axisLabel((v) => formatNumber(v)),
  };
}
