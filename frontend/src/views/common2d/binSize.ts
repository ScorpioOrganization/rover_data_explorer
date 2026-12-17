// The size of the cells of a binned result: as text, and as the bins of another query.
import type { Table } from "apache-arrow";
import type { TFunction } from "i18next";
import { isTime } from "../../model/fieldRef";
import type { Encoding } from "../../model/generated/Encoding";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { formatNumber } from "../timeseries/format";
import { tableMeta } from "./arrow";
import { formatDurationS } from "./duration";
import { unitOf } from "./values";

/**
 * `spec` with the bins its result `table` has, for the Tooltip queries: the server chooses a width
 * where the view has none, and enlarges the bins of a large result. Null as long as a binned view
 * has no result. A view of points and an axis of categories keep what they have.
 */
export function onBinsOf(spec: ViewSpec, table: Table | null): ViewSpec | null {
  const { x, y } = spec.encodings;
  const flat = spec.kind === "bar" || spec.kind === "histogram";
  if (!flat && !x?.bin && !y[0]?.bin) return spec;
  if (!table) return null;
  const on = (encoding: Encoding, key: string): Encoding => {
    const width = Number(tableMeta(table, key) ?? "");
    if (!(width > 0)) return encoding;
    return { ...encoding, bin: isTime(encoding.field) ? { time_ns: width } : { width } };
  };
  const encodings = {
    ...spec.encodings,
    x: x && on(x, "rde.bin_x"),
    y: flat ? y : y.map((e, i) => (i === 0 ? on(e, "rde.bin_y") : e)),
  };
  return { ...spec, encodings };
}

/** "Cells are 4 m x 4 m ..." when the server enlarged the bins of the view, else null. */
export function binsRaisedNote(
  table: Table,
  spec: ViewSpec,
  ctx: SchemaContext,
  t: TFunction,
): string | null {
  if (tableMeta(table, "rde.bins_raised") !== "true") return null;
  const axes = [
    ["rde.bin_x", spec.encodings.x],
    ["rde.bin_y", spec.encodings.y[0]],
  ] as const;
  const sizes = axes.flatMap(([key, encoding]) => {
    const size = tableMeta(table, key);
    // an axis of categories has no cell size
    if (!size || !encoding) return [];
    return isTime(encoding.field)
      ? [formatDurationS(Number(size) / 1e9, t)]
      : [`${formatNumber(Number(size))} ${unitOf(encoding.field, ctx)}`.trim()];
  });
  if (sizes.length === 0) return null;
  const size = sizes.join(" x ");
  // a bar and a histogram have bins on X only
  const flat = spec.kind === "bar" || spec.kind === "histogram";
  return flat ? t("common2d.bins_raised_1d", { size }) : t("common2d.bins_raised", { size });
}
