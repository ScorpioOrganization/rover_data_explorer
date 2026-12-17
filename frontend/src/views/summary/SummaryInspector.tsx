import { useTranslation } from "react-i18next";
import { InspectorSection } from "../../app/ui/InspectorSection";
import { Select } from "../../app/ui/Select";
import { TextInput } from "../../app/ui/TextInput";
import { AGGREGATES } from "../../builder/ChipMenu";
import { i18nKey } from "../../i18n/keys";
import type { Aggregate } from "../../model/generated/Aggregate";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { seriesLabel } from "../timeseries/series";
import type { InspectorProps } from "../types";
import { readStyle, validColumns } from "./style";
import "./summary.css";

/** The statistics that say something about a field, by its type. */
function fitting(field: string, ctx: SchemaContext): Aggregate[] {
  switch (ctx.field(field)?.ty) {
    case "text":
    case "text_list":
    case "float_list":
    case "int_list":
      return ["count"];
    case "enum":
      return ["count", "first", "last"];
    case "bool":
      return ["mean", "count", "first", "last"];
    default:
      return AGGREGATES.map(([id]) => id);
  }
}

/** The inspector of a summary: the statistics of each tile, the title and the tiles per row. */
export function SummaryInspector({ spec, ctx, onChange }: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const { y } = spec.encodings;
  const setAggregate = (index: number, aggregate: Aggregate | null) =>
    onChange({
      ...spec,
      encodings: { ...spec.encodings, y: y.map((e, i) => (i === index ? { ...e, aggregate } : e)) },
    });
  const setColumns = (text: string) => {
    const style: Record<string, unknown> = { ...(spec.style ?? {}) };
    if (text.trim() === "") delete style.columns;
    else if (validColumns(Number(text))) style.columns = Number(text);
    else return;
    onChange({ ...spec, style } as ViewSpec);
  };
  return (
    <>
      {y.length > 0 && (
        <InspectorSection
          id="summary.stats"
          title={i18nKey.t("summary.stats.section")}
          help="inspector.summary_stats"
        >
          <div className="rde-summary-form">
            {y.map((e, i) => {
              const name = seriesLabel({ field: e.field, split: null }, ctx);
              const fits = fitting(e.field, ctx);
              return (
                <label key={`${i} ${e.field}`} className="rde-summary-form-row">
                  <span>{name}</span>
                  <Select<Aggregate | "">
                    label={name}
                    value={e.aggregate ?? ""}
                    options={[
                      { value: "", label: t("summary.stats.all") },
                      ...AGGREGATES.filter(([id]) => fits.includes(id) || id === e.aggregate).map(
                        ([value, key]) => ({ value, label: t(key) }),
                      ),
                    ]}
                    onChange={(v) => setAggregate(i, v === "" ? null : v)}
                  />
                </label>
              );
            })}
          </div>
        </InspectorSection>
      )}
      <InspectorSection
        id="summary.style"
        title={i18nKey.t("summary.style.section")}
        help="inspector.style"
      >
        <div className="rde-summary-form">
          <label className="rde-summary-form-row">
            <span>{t("summary.style.title")}</span>
            <TextInput
              label={t("summary.style.title")}
              value={spec.title}
              onChange={(title) => onChange({ ...spec, title })}
            />
          </label>
          <label className="rde-summary-form-row">
            <span>{t("summary.style.columns")}</span>
            <TextInput
              type="number"
              label={t("summary.style.columns")}
              placeholder={t("summary.style.auto")}
              value={String(readStyle(spec.style).columns ?? "")}
              onChange={setColumns}
            />
          </label>
        </div>
      </InspectorSection>
    </>
  );
}
