import { useId, useMemo, useState } from "react";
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
 * search as the data tree. `filter` hides fields it rejects (it gets null for Time). The focus
 * stays in the search; ArrowUp, ArrowDown, Home and End move the active option (announced with
 * aria-activedescendant) and Enter picks it. A popover that holds the picker opens with the focus
 * in the search. `describedBy` describes the search (a form error).
 */
export function FieldPicker(p: {
  value: string | null;
  onChange(field: string): void;
  allowTime?: boolean;
  filter?(info: FieldInfo | null): boolean;
  describedBy?: string;
  invalid?: boolean;
}) {
  const { t } = useTranslation();
  const schema = useSessionStore((s) => s.schema);
  const [query, setQuery] = useState("");
  // the active option, by position; a new search starts at the first one
  const [active, setActive] = useState(0);
  const listId = useId();
  const { filter, allowTime } = p;

  const tree = useMemo(() => (schema ? buildTree(schema) : []), [schema]);
  const rows = useMemo(
    () =>
      leaves(filterTree(tree, query)).filter((leaf) => {
        if (leaf.kind === "time") return allowTime === true && (filter?.(null) ?? true);
        return filter?.(leaf.info) ?? true;
      }),
    [tree, query, filter, allowTime],
  );

  const shown = rows.slice(0, MAX_ROWS);
  const at = Math.min(active, shown.length - 1);
  const optionId = (i: number) => `${listId}-${i}`;
  const move = (to: number) => {
    const i = Math.max(0, Math.min(shown.length - 1, to));
    setActive(i);
    document.getElementById(optionId(i))?.scrollIntoView?.({ block: "nearest" });
  };

  return (
    <div className="rde-picker">
      <TextInput
        type="search"
        data-popover-focus
        data-escape-clears
        label={t("datatree.picker.label")}
        placeholder={t("datatree.searchPlaceholder")}
        value={query}
        onChange={(q) => {
          setQuery(q);
          setActive(0);
        }}
        aria-controls={listId}
        aria-activedescendant={at >= 0 ? optionId(at) : undefined}
        aria-describedby={p.describedBy}
        aria-invalid={p.invalid ? true : undefined}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            move(at + 1);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            move(at - 1);
          } else if (e.key === "Home" && shown.length > 0) {
            e.preventDefault();
            move(0);
          } else if (e.key === "End" && shown.length > 0) {
            e.preventDefault();
            move(shown.length - 1);
          } else if (e.key === "Enter" && shown[at]) {
            e.preventDefault();
            p.onChange(shown[at].field);
          } else if (e.key === "Escape" && query !== "") {
            e.stopPropagation();
            setQuery("");
            setActive(0);
          }
        }}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label={t("datatree.picker.list")}
        className="rde-picker-list"
      >
        {shown.map((leaf, i) => (
          <li
            key={leaf.field}
            id={optionId(i)}
            role="option"
            aria-selected={p.value === leaf.field}
            data-active={i === at ? "true" : undefined}
            data-field={leaf.field}
            className="rde-picker-option"
            onClick={() => {
              setActive(i);
              p.onChange(leaf.field);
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
