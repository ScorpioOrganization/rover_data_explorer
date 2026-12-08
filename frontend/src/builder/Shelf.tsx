import { useTranslation } from "react-i18next";
import type { Encoding } from "../model/generated/Encoding";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import { addFieldToSpec, removeFieldFromSpec } from "../model/viewSpec";
import type { ShelfId } from "../views/types";
import { FieldChip } from "./FieldChip";
import { FilterShelf } from "./FilterShelf";
import { ShelfFrame } from "./ShelfFrame";
import { shelfDef } from "./shelfLogic";

/** The encodings on a shelf (none for filter, which holds conditions). */
function encodingsOf(spec: ViewSpec, id: ShelfId): Encoding[] {
  const e = spec.encodings;
  switch (id) {
    case "filter":
      return [];
    case "y":
    case "tooltip":
      return e[id];
    default: {
      const one = e[id];
      return one ? [one] : [];
    }
  }
}

/** The spec with encoding `index` of shelf `id` replaced by `next`. */
function withEncoding(spec: ViewSpec, id: ShelfId, index: number, next: Encoding): ViewSpec {
  const e = spec.encodings;
  if (id === "y" || id === "tooltip") {
    return { ...spec, encodings: { ...e, [id]: e[id].map((x, i) => (i === index ? next : x)) } };
  }
  return { ...spec, encodings: { ...e, [id]: next } };
}

/**
 * One shelf of the selected view: its chips (or, for Filter, the view conditions) and the drop
 * target. Shelves outside the type's `shelves` are shown dimmed and refuse drops.
 */
export function Shelf(p: {
  id: ShelfId;
  spec: ViewSpec;
  ctx: SchemaContext;
  onChange(next: ViewSpec): void;
}) {
  const { t } = useTranslation();
  const def = shelfDef(p.spec, p.id);
  if (p.id === "filter") {
    return <FilterShelf def={def} spec={p.spec} ctx={p.ctx} onChange={p.onChange} />;
  }
  const chips = encodingsOf(p.spec, p.id);
  return (
    <ShelfFrame
      id={p.id}
      def={def}
      spec={p.spec}
      ctx={p.ctx}
      onField={(field) => p.onChange(addFieldToSpec(p.spec, field, p.id))}
    >
      {chips.map((encoding, i) => (
        <FieldChip
          key={`${encoding.field}#${i}`}
          encoding={encoding}
          shelf={def}
          spec={p.spec}
          ctx={p.ctx}
          onChange={(next) => p.onChange(withEncoding(p.spec, p.id, i, next))}
          onRemove={() => p.onChange(removeFieldFromSpec(p.spec, p.id, i))}
        />
      ))}
      {chips.length === 0 && def && <p className="rde-shelf-hint">{t("shelves.dropHere")}</p>}
    </ShelfFrame>
  );
}
