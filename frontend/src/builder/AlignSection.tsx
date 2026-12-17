import { useState } from "react";
import { useTranslation } from "react-i18next";
import { InspectorSection } from "../app/ui/InspectorSection";
import { Select, type SelectOption } from "../app/ui/Select";
import { TextInput } from "../app/ui/TextInput";
import i18n from "../i18n";
import { i18nKey } from "../i18n/keys";
import { entryOf } from "../model/fieldRef";
import type { Align } from "../model/generated/Align";
import type { AlignMethod } from "../model/generated/AlignMethod";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import { defaultBaseEntry, encodingEntries, needsAlign } from "../model/viewSpec";
import { ANY_STEP } from "./ChipMenu";
import { baseEntry } from "./shelfLogic";

/** The methods with the i18n keys of their name and of their explanation. */
const METHODS: { id: AlignMethod; name: string; explain: string }[] = [
  {
    id: "previous",
    name: i18nKey.t("inspector.align.methods.previous"),
    explain: i18nKey.t("inspector.align.explain.previous"),
  },
  {
    id: "nearest",
    name: i18nKey.t("inspector.align.methods.nearest"),
    explain: i18nKey.t("inspector.align.explain.nearest"),
  },
  {
    id: "linear",
    name: i18nKey.t("inspector.align.methods.linear"),
    explain: i18nKey.t("inspector.align.explain.linear"),
  },
];

/** The kinds that read every field on the times of its own topic. */
const OWN_TIMES = new Set<ViewSpec["kind"]>(["events", "summary"]);

/** True when the inspector shows Align on: fields of several topics that the view pairs. */
export function showsAlign(spec: ViewSpec): boolean {
  return !OWN_TIMES.has(spec.kind) && needsAlign(spec);
}

/**
 * The entry of a time series split that is matched onto the series' times: the split's topic
 * when some Y field is of another topic; else null (decision 0013).
 */
function matchedSplitEntry(spec: ViewSpec): string | null {
  const split = spec.encodings.split;
  const entry = split ? entryOf(split.field) : null;
  if (entry === null) return null;
  return spec.encodings.y.some((y) => entryOf(y.field) !== entry) ? entry : null;
}

/** The topics matched onto the base times: a time series' split, else every non base entry. */
function matchedEntries(spec: ViewSpec, ctx: SchemaContext): string[] {
  if (spec.kind === "timeseries") {
    const split = matchedSplitEntry(spec);
    return split === null ? [] : [split];
  }
  const base = baseEntry(spec, ctx);
  return encodingEntries(spec).filter((e) => e !== base);
}

/** Seconds as short text: at most three decimals, no trailing zeros. */
function secondsText(s: number): string {
  return String(Number(s.toFixed(3)));
}

/**
 * The tolerance used without one set: each matched topic's hold, "until it changes" for an on
 * change topic. Example: "default: vesc1_temperature 25 s, autonomy_manager_state until it
 * changes". Empty text when nothing is matched.
 */
export function defaultToleranceText(spec: ViewSpec, ctx: SchemaContext): string {
  const matched = matchedEntries(spec, ctx);
  if (matched.length === 0) return "";
  const items = matched.map((entry) => {
    const hold = ctx.holdS(entry);
    return hold === null
      ? i18n.t("inspector.align.holdUntilChange", { entry })
      : i18n.t("inspector.align.holdSeconds", { entry, seconds: secondsText(hold) });
  });
  return i18n.t("inspector.align.defaultTolerance", { items: items.join(", ") });
}

/**
 * Align on: how values of several topics pair. A pairing view shows the base topic, the method,
 * the tolerance and an explanation. A time series says each series is on its own times and shows
 * the tolerance only for a split of another topic; a split always takes the previous sample
 * (R-M2-14), so its method is shown, not offered. Renders nothing when the view needs no
 * alignment (see showsAlign).
 */
export function AlignSection(p: {
  spec: ViewSpec;
  ctx: SchemaContext;
  onChange(next: ViewSpec): void;
}) {
  if (!showsAlign(p.spec)) return null;
  return (
    <InspectorSection
      id="inspector.align"
      title={i18nKey.t("inspector.align.title")}
      help="inspector.align"
    >
      <AlignBody key={p.spec.id} {...p} />
    </InspectorSection>
  );
}

function AlignBody({ spec, ctx, onChange }: Parameters<typeof AlignSection>[0]) {
  const { t } = useTranslation();
  const defaultBase = defaultBaseEntry(spec, ctx.schema) ?? "";
  const stored: Align = spec.align ?? { base: defaultBase, method: "previous", tolerance_s: null };
  // a base outside the view's topics (a saved file) is replaced by the default on the next edit
  const align: Align = encodingEntries(spec).includes(stored.base)
    ? stored
    : { ...stored, base: defaultBase };
  const [tolerance, setTolerance] = useState(() =>
    align.tolerance_s === null ? "" : String(align.tolerance_s),
  );
  const set = (patch: Partial<Align>) => onChange({ ...spec, align: { ...align, ...patch } });

  const timeseries = spec.kind === "timeseries";
  const splitEntry = spec.encodings.split ? entryOf(spec.encodings.split.field) : null;
  // only the view's topics are offered
  const entries = encodingEntries(spec);
  const base = align.base;
  // a split always takes the previous sample (R-M2-14)
  const splitMatched = timeseries
    ? matchedSplitEntry(spec) !== null
    : splitEntry !== null && splitEntry !== base;
  const method: AlignMethod = timeseries ? "previous" : align.method;

  const changeTolerance = (text: string) => {
    setTolerance(text);
    if (text.trim() === "") {
      set({ tolerance_s: null });
      return;
    }
    const n = Number(text);
    // negative and non numbers are not taken (the server refuses them); the text stays
    if (Number.isFinite(n) && n >= 0) set({ tolerance_s: n });
  };

  const baseOptions: SelectOption<string>[] = entries.map((entry) => ({
    value: entry,
    label: entry === defaultBase ? t("inspector.align.baseDefault", { entry }) : entry,
  }));
  const methodOptions: SelectOption<AlignMethod>[] = METHODS.map((m) => ({
    value: m.id,
    label: t(m.name),
  }));
  const explain = METHODS.find((m) => m.id === method)?.explain ?? "";
  const showSettings = !timeseries || splitMatched;

  return (
    <div className="rde-align">
      {timeseries && <p className="rde-align-note">{t("inspector.align.ownTimes")}</p>}
      {!timeseries && (
        <label className="rde-inspector-row">
          <span>{t("inspector.align.base")}</span>
          <Select
            label={t("inspector.align.base")}
            value={base}
            options={baseOptions}
            onChange={(v) => set({ base: v })}
          />
        </label>
      )}
      {showSettings && (
        <>
          <label className="rde-inspector-row">
            <span>{t("inspector.align.method")}</span>
            <Select
              label={t("inspector.align.method")}
              value={method}
              options={methodOptions}
              disabled={timeseries}
              onChange={(v) => set({ method: v })}
            />
          </label>
          <label className="rde-inspector-row">
            <span>{t("inspector.align.tolerance")}</span>
            <TextInput
              type="number"
              min={0}
              step={ANY_STEP}
              inputMode="decimal"
              label={t("inspector.align.tolerance")}
              placeholder={defaultToleranceText(spec, ctx)}
              value={tolerance}
              onChange={changeTolerance}
            />
          </label>
          <p className="rde-align-note">{t(explain)}</p>
          {splitMatched && <p className="rde-align-note">{t("inspector.align.splitPrevious")}</p>}
        </>
      )}
    </div>
  );
}
