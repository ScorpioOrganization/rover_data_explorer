import { useTranslation } from "react-i18next";
import { Button } from "../../app/ui/Button";
import { InspectorSection } from "../../app/ui/InspectorSection";
import { Switch } from "../../app/ui/Switch";
import { TextInput } from "../../app/ui/TextInput";
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { InspectorProps } from "../types";
import { allLanes, readStyle, withStyle } from "./style";
import "./events.css";

/** The Style section of an events view: title, and per lane shown or hidden and its order. */
export function EventsStyleInspector({ spec, onChange }: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const style = readStyle(spec.style);
  const lanes = allLanes(spec, style);
  const hidden = new Set(style.hidden ?? []);

  const setShown = (field: string, on: boolean) => {
    const rest = (style.hidden ?? []).filter((f) => f !== field);
    onChange(withStyle(spec, { hidden: on ? rest : [...rest, field] }));
  };
  const move = (i: number, dir: -1 | 1) => {
    const order = [...lanes];
    const [field] = order.splice(i, 1);
    if (field === undefined) return;
    order.splice(i + dir, 0, field);
    onChange(withStyle(spec, { laneOrder: order }));
  };

  return (
    <InspectorSection
      id="events.style"
      title={i18nKey.t("events.style.section")}
      help="inspector.style"
    >
      <div className="rde-ev-style">
        <label className="rde-ev-style-row">
          <span>{t("events.style.title")}</span>
          <TextInput
            label={t("events.style.title")}
            value={spec.title}
            onChange={(title) => onChange({ ...spec, title })}
          />
        </label>
        {lanes.length > 0 && (
          <div className="rde-ev-style" role="group" aria-label={t("events.style.lanes")}>
            <span>{t("events.style.lanes")}</span>
            {lanes.map((field, i) => (
              <div key={field} className="rde-ev-lane">
                <Switch
                  checked={!hidden.has(field)}
                  label={field}
                  onChange={(on) => setShown(field, on)}
                />
                <Button
                  variant="ghost"
                  disabled={i === 0}
                  aria-label={t("events.style.moveUp", { lane: field })}
                  onClick={() => move(i, -1)}
                >
                  {t("events.style.up")}
                </Button>
                <Button
                  variant="ghost"
                  disabled={i === lanes.length - 1}
                  aria-label={t("events.style.moveDown", { lane: field })}
                  onClick={() => move(i, 1)}
                >
                  {t("events.style.down")}
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </InspectorSection>
  );
}
