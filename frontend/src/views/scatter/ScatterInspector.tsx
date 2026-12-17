import { useTranslation } from "react-i18next";
import { InspectorSection } from "../../app/ui/InspectorSection";
import { TextInput } from "../../app/ui/TextInput";
import { i18nKey } from "../../i18n/keys";
import { isTime } from "../../model/fieldRef";
import type { Encoding } from "../../model/generated/Encoding";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { BinningRow } from "../common/BinningForm";
import { ColorRange, NumberField } from "../common/formFields";
import type { InspectorProps } from "../types";
import { isNumeric } from "../common2d";
import { isBinned } from "./defaults";
import { DEFAULT_POINT_SIZE, readStyle, validPointSize, withStyle } from "./style";

/** The inspector of a scatter: the bins when it draws cells, title, point size and colours. */
export function ScatterInspector({ spec, ctx, onChange }: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const e = spec.encodings;
  const style = readStyle(spec.style);
  // without any bin the view draws points again, so the only one stays while its width is typed
  const only = !(e.x?.bin && e.y[0]?.bin);
  const row = (encoding: Encoding | null | undefined, set: (next: Encoding) => void) => {
    if (!encoding) return null;
    const time = isTime(encoding.field);
    // an enum or a bool has one cell per value
    if (!time && !isNumeric(encoding.field, ctx)) return null;
    const name = time ? t("common2d.time") : encoding.field;
    return (
      <BinningRow
        name={name}
        encoding={encoding}
        required={only && encoding.bin !== null}
        onChange={set}
      />
    );
  };
  return (
    <>
      {isBinned(spec) && (
        <InspectorSection
          id="scatter.binning"
          title={i18nKey.t("common2d.binning")}
          help="inspector.binning"
        >
          <div className="rde-form" data-testid="scatter-binning">
            {row(e.x, (x) => onChange({ ...spec, encodings: { ...e, x } }))}
            {row(e.y[0], (y) => onChange({ ...spec, encodings: { ...e, y: [y] } }))}
          </div>
        </InspectorSection>
      )}
      <InspectorSection
        id="scatter.style"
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
          {!isBinned(spec) && !e.size && (
            <label className="rde-form-row">
              <span>{t("scatter.style.point_size")}</span>
              <NumberField
                label={t("scatter.style.point_size")}
                value={style.point_size ?? DEFAULT_POINT_SIZE}
                valid={validPointSize}
                onChange={(point_size) => onChange(withStyle(spec, { point_size }))}
              />
            </label>
          )}
          <ColorRange
            key={spec.id}
            value={style.color_range ?? null}
            ofTime={isTime(spec.encodings.color?.field ?? "")}
            onChange={(color_range) => onChange(withStyle(spec, { color_range }))}
          />
        </div>
      </InspectorSection>
    </>
  );
}
