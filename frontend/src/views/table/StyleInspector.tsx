import { useTranslation } from "react-i18next";
import { Button } from "../../app/ui/Button";
import { InspectorSection } from "../../app/ui/InspectorSection";
import { Switch } from "../../app/ui/Switch";
import { TextInput } from "../../app/ui/TextInput";
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { InspectorProps } from "../types";
import { dataColumns, picksColumns, readStyle, withStyle } from "./style";
import "./table.css";

/**
 * The Style section of a table: title, clearing sort and filters, and for a table without Y
 * fields the columns of its topic that are shown (style.columns; with Y fields the Y shelf is the
 * column list).
 */
export function TableStyleInspector({ spec, ctx, onChange }: InspectorProps<ViewSpec>) {
  const { t } = useTranslation();
  const style = readStyle(spec.style);
  const all = picksColumns(spec) ? dataColumns(spec, ctx).map((c) => c.name) : [];
  const shown = style.columns ? all.filter((n) => style.columns?.includes(n)) : all;
  const filtered = Object.values(style.filters ?? {}).some((text) => text.trim() !== "");

  const setShown = (name: string, on: boolean) => {
    const next = all.filter((n) => (n === name ? on : shown.includes(n)));
    // every column shown is the default: no key
    onChange(withStyle(spec, { columns: next.length === all.length ? undefined : next }));
  };

  return (
    <InspectorSection
      id="table.style"
      title={i18nKey.t("table.style.section")}
      help="inspector.style"
    >
      <div className="rde-table-style">
        <label className="rde-table-style-row">
          <span>{t("table.style.title")}</span>
          <TextInput
            label={t("table.style.title")}
            value={spec.title}
            onChange={(title) => onChange({ ...spec, title })}
          />
        </label>
        {all.length > 0 && (
          <div className="rde-table-style" role="group" aria-label={t("table.style.columns")}>
            <span>{t("table.style.columns")}</span>
            {all.map((name) => (
              <Switch
                key={name}
                checked={shown.includes(name)}
                label={name}
                onChange={(on) => setShown(name, on)}
              />
            ))}
          </div>
        )}
        {(style.sort !== undefined || filtered) && (
          <Button
            onClick={() => onChange(withStyle(spec, { sort: undefined, filters: undefined }))}
          >
            {t("table.style.clear")}
          </Button>
        )}
      </div>
    </InspectorSection>
  );
}
