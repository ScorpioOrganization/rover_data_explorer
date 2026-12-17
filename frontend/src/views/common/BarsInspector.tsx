import { useTranslation } from "react-i18next";
import { InspectorSection } from "../../app/ui/InspectorSection";
import { Switch } from "../../app/ui/Switch";
import { TextInput } from "../../app/ui/TextInput";
import { i18nKey } from "../../i18n/keys";
import { isTime } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { isNumeric } from "../common2d";
import type { InspectorProps } from "../types";
import { BinningRow } from "./BinningForm";

/** The inspector of a bar chart and a histogram: the bin of X, the title and one switch. */
export function BarsInspector(
  p: InspectorProps<ViewSpec> & {
    /** The style key the switch sets, and its name. */
    option: { key: string; checked: boolean; label: string };
  },
) {
  const { spec, ctx, onChange, option } = p;
  const { t } = useTranslation();
  const { x } = spec.encodings;
  const time = x !== null && isTime(x.field);
  return (
    <>
      {/* any other field has one bar per value */}
      {x && (time || isNumeric(x.field, ctx)) && (
        <InspectorSection
          id={`${spec.kind}.binning`}
          title={i18nKey.t("common2d.binning")}
          help="inspector.binning"
        >
          <div className="rde-form">
            <BinningRow
              name={time ? t("common2d.time") : x.field}
              encoding={x}
              onChange={(next) => onChange({ ...spec, encodings: { ...spec.encodings, x: next } })}
            />
          </div>
        </InspectorSection>
      )}
      <InspectorSection
        id={`${spec.kind}.style`}
        title={i18nKey.t("common2d.style.section")}
        help="inspector.style"
      >
        <div className="rde-form">
          <label className="rde-form-row">
            <span>{t("common2d.style.title")}</span>
            <TextInput
              label={t("common2d.style.title")}
              value={spec.title}
              onChange={(title) => onChange({ ...spec, title })}
            />
          </label>
          <Switch
            checked={option.checked}
            label={option.label}
            onChange={(on) =>
              onChange({ ...spec, style: { ...(spec.style ?? {}), [option.key]: on } } as ViewSpec)
            }
          />
        </div>
      </InspectorSection>
    </>
  );
}
