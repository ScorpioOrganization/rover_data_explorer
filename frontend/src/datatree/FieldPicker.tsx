import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "../app/stores/sessionStore";
import { TextInput } from "../app/ui";
import type { FieldInfo } from "../model/generated/FieldInfo";
import { buildTree } from "./buildTree";
import { filterTree, leaves } from "./search";
import "./datatree.css";

/** Most rows rendered at once; a longer result asks for a narrower search. */
const MAX_ROWS = 300;

/**
 * A searchable list of the fields of the open session (and Time with `allowTime`), with the same
 * search as the data tree. `filter` hides fields it rejects (it gets null for Time).
 */
export function FieldPicker(p: {
  value: string | null;
  onChange(field: string): void;
  allowTime?: boolean;
  filter?(info: FieldInfo | null): boolean;
}) {
  const { t } = useTranslation();
  const schema = useSessionStore((s) => s.schema);
  const [query, setQuery] = useState("");
  const { filter, allowTime } = p;

  const rows = useMemo(() => {
    const tree = schema ? buildTree(schema) : [];
    return leaves(filterTree(tree, query)).filter((leaf) => {
      if (leaf.kind === "time") return allowTime === true && (filter?.(null) ?? true);
      return filter?.(leaf.info) ?? true;
    });
  }, [schema, query, filter, allowTime]);

  const shown = rows.slice(0, MAX_ROWS);
  return (
    <div className="rde-picker">
      <TextInput
        type="search"
        label={t("datatree.picker.label")}
        placeholder={t("datatree.searchPlaceholder")}
        value={query}
        onChange={setQuery}
        onKeyDown={(e) => {
          if (e.key === "Enter" && shown[0]) {
            e.preventDefault();
            p.onChange(shown[0].field);
          } else if (e.key === "Escape" && query !== "") {
            e.stopPropagation();
            setQuery("");
          }
        }}
      />
      <ul role="listbox" aria-label={t("datatree.picker.list")} className="rde-picker-list">
        {shown.map((leaf) => (
          <li
            key={leaf.field}
            role="option"
            aria-selected={p.value === leaf.field}
            tabIndex={0}
            className="rde-picker-option"
            onClick={() => p.onChange(leaf.field)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                p.onChange(leaf.field);
              }
            }}
          >
            {leaf.kind === "time" ? (
              <span>{t("datatree.time")}</span>
            ) : (
              <>
                <span className="rde-mono">{leaf.field}</span>
                {leaf.info.unit !== null && leaf.info.unit !== "" && (
                  <span className="rde-badge rde-badge-unit">{leaf.info.unit}</span>
                )}
              </>
            )}
          </li>
        ))}
        {shown.length === 0 && <li className="rde-picker-empty">{t("datatree.picker.none")}</li>}
      </ul>
      {rows.length > shown.length && (
        <p className="rde-picker-more">
          {t("datatree.picker.more", { count: rows.length - shown.length })}
        </p>
      )}
    </div>
  );
}
