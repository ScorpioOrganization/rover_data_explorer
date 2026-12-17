import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Select, type SelectOption } from "../app/ui/Select";
import { i18nKey } from "../i18n/keys";
import type { Bin } from "../model/generated/Bin";
import type { Encoding } from "../model/generated/Encoding";
import type { TimeFormat } from "../model/generated/TimeFormat";
import type { ShelfDef } from "../views/types";
import { StampSwitch } from "./ChipMenu";

/** Option value of "like the timeline": time_format null (the time mode of the timeline). */
const LIKE_TIMELINE = "timeline";

/** Show as choices of Time with their i18n keys. */
const FORMATS: [TimeFormat | typeof LIKE_TIMELINE, string][] = [
  [LIKE_TIMELINE, i18nKey.t("shelves.showAs.likeTimeline")],
  ["clock", i18nKey.t("shelves.showAs.clock")],
  ["since_start", i18nKey.t("shelves.showAs.sinceStart")],
  ["seconds_since_start", i18nKey.t("shelves.showAs.secondsSinceStart")],
];

/** Time bins in seconds (docs/ui/README.md "Time"), as option values, with their i18n keys. */
const TIME_BINS: [string, string][] = [
  ["none", i18nKey.t("shelves.bin.none")],
  ["10", i18nKey.t("shelves.bin.s10")],
  ["60", i18nKey.t("shelves.bin.min1")],
  ["300", i18nKey.t("shelves.bin.min5")],
];

/** The option value of a Time bin: its seconds, "none" without a time bin. */
export function timeBinValue(bin: Bin | null): string {
  return bin && "time_ns" in bin ? String(bin.time_ns / 1e9) : "none";
}

/** The choices of a Time bin; a custom one of a saved file is kept as an extra choice. */
export function timeBinOptions(bin: Bin | null, t: TFunction): SelectOption<string>[] {
  const options = TIME_BINS.map(([value, key]) => ({ value, label: t(key) }));
  const current = timeBinValue(bin);
  if (!options.some((o) => o.value === current))
    options.push({ value: current, label: t("shelves.bin.seconds", { seconds: current }) });
  return options;
}

/**
 * The menu of a Time chip: show as (like the timeline, the default, as `time_format` null; clock,
 * since start, seconds since start), the bin when the shelf bins (none, 10 s, 1 min, 5 min as
 * `{ time_ns }`), and the header stamp switch with `stamp`.
 */
export function TimeChipMenu(p: {
  encoding: Encoding;
  shelf: ShelfDef | undefined;
  stamp: boolean;
  onChange(next: Encoding): void;
}) {
  const { t } = useTranslation();
  const e = p.encoding;
  const formats: SelectOption<TimeFormat | typeof LIKE_TIMELINE>[] = FORMATS.map(
    ([value, key]) => ({
      value,
      label: t(key),
    }),
  );

  return (
    <div className="rde-chip-menu-body">
      <label className="rde-chip-menu-row">
        <span>{t("shelves.showAs.label")}</span>
        <Select
          label={t("shelves.showAs.label")}
          value={e.time_format ?? LIKE_TIMELINE}
          options={formats}
          onChange={(v) => p.onChange({ ...e, time_format: v === LIKE_TIMELINE ? null : v })}
        />
      </label>
      {p.shelf?.bin && (
        <label className="rde-chip-menu-row">
          <span>{t("shelves.bin.label")}</span>
          <Select
            label={t("shelves.bin.label")}
            value={timeBinValue(e.bin)}
            options={timeBinOptions(e.bin, t)}
            onChange={(v) =>
              p.onChange({ ...e, bin: v === "none" ? null : { time_ns: Number(v) * 1e9 } })
            }
          />
        </label>
      )}
      {p.stamp && <StampSwitch encoding={e} onChange={p.onChange} />}
    </div>
  );
}
