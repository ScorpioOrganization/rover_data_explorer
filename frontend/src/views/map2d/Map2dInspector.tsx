import { useTranslation } from "react-i18next";
import { Button } from "../../app/ui/Button";
import { IconButton } from "../../app/ui/IconButton";
import { InspectorSection } from "../../app/ui/InspectorSection";
import { Select } from "../../app/ui/Select";
import { Switch } from "../../app/ui/Switch";
import { TextInput } from "../../app/ui/TextInput";
import { AGGREGATES } from "../../builder/ChipMenu";
import { i18nKey } from "../../i18n/keys";
import type { Bin } from "../../model/generated/Bin";
import { isTime } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { CELL_M, heatmapMark, pathMark } from "../marks2d";
import type { InspectorProps } from "../types";
import { ColorRange, NumberField } from "../common/formFields";
import { effectiveOverlays } from "./overlays";
import { DEFAULT_MARKERS, readStyle, withStyle, type Map2dMarker } from "./style";
import "./map2d.css";

/** The spec with `bin` on X and Y. */
function withBin(spec: ViewSpec, bin: Bin): ViewSpec {
  const { x, y } = spec.encodings;
  return {
    ...spec,
    encodings: { ...spec.encodings, x: x && { ...x, bin }, y: y.map((e) => ({ ...e, bin })) },
  };
}

function Layers({ spec, ctx, onChange }: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const { x, color } = spec.encodings;
  const bin = x?.bin ?? spec.encodings.y[0]?.bin ?? null;
  const size = bin && "width" in bin ? bin.width : CELL_M;
  return (
    <div className="rde-form">
      <label className="rde-form-row">
        <span>{t("map2d.layers.draw_as")}</span>
        <Select
          label={t("map2d.layers.draw_as")}
          value={bin ? "heatmap" : "path"}
          options={[
            { value: "path", label: t("map2d.layers.path") },
            { value: "heatmap", label: t("map2d.layers.heatmap") },
          ]}
          onChange={(v) => onChange((v === "heatmap" ? heatmapMark : pathMark).apply(spec, ctx))}
        />
      </label>
      {bin && (
        <>
          <label className="rde-form-row">
            <span>{t("map2d.layers.cell_size")}</span>
            <NumberField
              label={t("map2d.layers.cell_size")}
              value={size}
              valid={(n) => n > 0}
              onChange={(width) => onChange(withBin(spec, { width }))}
            />
          </label>
          {color && (
            <label className="rde-form-row">
              <span>{t("map2d.layers.aggregation")}</span>
              <Select
                label={t("map2d.layers.aggregation")}
                value={color.aggregate ?? "mean"}
                options={AGGREGATES.map(([value, key]) => ({ value, label: t(key) }))}
                onChange={(aggregate) =>
                  onChange({
                    ...spec,
                    encodings: { ...spec.encodings, color: { ...color, aggregate } },
                  })
                }
              />
            </label>
          )}
          <label className="rde-form-row">
            <span>{t("map2d.layers.min_count")}</span>
            <NumberField
              label={t("map2d.layers.min_count")}
              value={readStyle(spec.style).min_count ?? 1}
              valid={(n) => Number.isInteger(n) && n >= 1}
              onChange={(min_count) => onChange(withStyle(spec, { min_count }))}
            />
          </label>
        </>
      )}
    </div>
  );
}

function Overlays({ spec, ctx, onChange }: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const overlays = effectiveOverlays(spec, ctx);
  if (overlays.length === 0) return <p>{t("map2d.overlays.none")}</p>;
  return (
    <div className="rde-form">
      {overlays.map((o) => {
        const known = ctx.field(o.x) !== undefined && ctx.field(o.y) !== undefined;
        return (
          <label key={o.id} className="rde-map-check">
            <input
              type="checkbox"
              checked={o.visible && known}
              disabled={!known}
              onChange={(e) => {
                const visible = e.target.checked;
                const next = overlays.map((x) => (x.id === o.id ? { ...x, visible } : x));
                onChange(withStyle(spec, { overlays: next }));
              }}
            />
            <span>{known ? o.label : t("map2d.overlays.missing", { label: o.label })}</span>
          </label>
        );
      })}
    </div>
  );
}

function Markers({ spec, onChange }: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const markers = readStyle(spec.style).markers ?? DEFAULT_MARKERS;
  const set = (next: Map2dMarker[]) => onChange(withStyle(spec, { markers: next }));
  const edit = (i: number, patch: Partial<Map2dMarker>) =>
    set(markers.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  return (
    <div className="rde-form">
      {markers.map((m, i) => (
        // rows have no id; their inputs show the value of the spec when it changes
        <div key={i} className="rde-form-inline">
          <TextInput
            label={t("map2d.markers.label", { n: i + 1 })}
            value={m.label}
            onChange={(label) => edit(i, { label })}
          />
          <NumberField
            label={t("map2d.markers.x", { n: i + 1 })}
            value={m.x}
            onChange={(x) => edit(i, { x })}
          />
          <NumberField
            label={t("map2d.markers.y", { n: i + 1 })}
            value={m.y}
            onChange={(y) => edit(i, { y })}
          />
          <IconButton
            icon="close"
            size={14}
            label={t("map2d.markers.remove", { n: i + 1 })}
            onClick={() => set(markers.filter((_, j) => j !== i))}
          />
        </div>
      ))}
      <Button onClick={() => set([...markers, { label: "", x: 0, y: 0 }])}>
        {t("map2d.markers.add")}
      </Button>
    </div>
  );
}

/** The inspector sections of a map: layers, overlays, markers and style. */
export function Map2dInspector(p: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const { spec, onChange } = p;
  const style = readStyle(spec.style);
  return (
    <>
      <InspectorSection
        id="map2d.layers"
        title={i18nKey.t("map2d.layers.section")}
        help="inspector.map2d_layers"
      >
        <Layers {...p} />
      </InspectorSection>
      <InspectorSection
        id="map2d.overlays"
        title={i18nKey.t("map2d.overlays.section")}
        help="inspector.map2d_overlays"
      >
        <Overlays {...p} />
      </InspectorSection>
      <InspectorSection
        id="map2d.markers"
        title={i18nKey.t("map2d.markers.section")}
        help="inspector.map2d_markers"
      >
        <Markers {...p} />
      </InspectorSection>
      <InspectorSection
        id="map2d.style"
        title={i18nKey.t("map2d.style.section")}
        help="inspector.style"
      >
        <div className="rde-form">
          <label className="rde-form-row">
            <span>{t("map2d.style.title")}</span>
            <TextInput
              label={t("map2d.style.title")}
              value={spec.title}
              onChange={(title) => onChange({ ...spec, title })}
            />
          </label>
          <Switch
            checked={style.robot !== false}
            label={t("map2d.style.robot")}
            onChange={(robot) => onChange(withStyle(spec, { robot }))}
          />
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
