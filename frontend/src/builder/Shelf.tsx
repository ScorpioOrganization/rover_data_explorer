import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Encoding } from "../model/generated/Encoding";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import { removeFieldFromSpec } from "../model/viewSpec";
import { getViewType } from "../views/registry";
import type { ShelfDef, ShelfId } from "../views/types";
import { FieldChip } from "./FieldChip";
import { FilterShelf } from "./FilterShelf";
import { ShelfFrame } from "./ShelfFrame";
import { addToShelf, shelfDef } from "./shelfLogic";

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
  const def = shelfDef(p.spec, p.id);
  if (p.id === "filter") {
    return <FilterShelf def={def} spec={p.spec} ctx={p.ctx} onChange={p.onChange} />;
  }
  return <FieldShelf {...p} def={def} />;
}

/** The encodings of a list shelf with chip `from` moved to place `to`. */
function withMoved(spec: ViewSpec, id: "y" | "tooltip", from: number, to: number): ViewSpec {
  const list = [...spec.encodings[id]];
  list.splice(to, 0, ...list.splice(from, 1));
  return { ...spec, encodings: { ...spec.encodings, [id]: list } };
}

function FieldShelf(p: {
  id: ShelfId;
  def: ShelfDef | undefined;
  spec: ViewSpec;
  ctx: SchemaContext;
  onChange(next: ViewSpec): void;
}) {
  const { t } = useTranslation();
  const { id, def, spec } = p;
  const chips = encodingsOf(spec, id);
  const list = id === "y" || id === "tooltip" ? id : null;
  const ordered = list !== null && def?.multiple === true && chips.length > 1;
  const axes = id === "y" ? getViewType(spec.kind)?.yAxes : undefined;
  /** The chip being dragged, by place. */
  const [dragged, setDragged] = useState<number | null>(null);
  /** What the last move did, for screen readers. */
  const [moved, setMoved] = useState("");
  // The browser drops the focus of an element that is moved in the document: give it back.
  const focused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = focused.current;
    focused.current = null;
    if (el?.isConnected && document.activeElement !== el) el.focus();
  }, [spec]);

  const move = (from: number, to: number) => {
    const field = chips[from]?.field;
    if (list === null || field === undefined || to < 0 || to >= chips.length || to === from) return;
    focused.current = document.activeElement as HTMLElement | null;
    setMoved(t("shelves.moved", { field, at: to + 1, count: chips.length }));
    p.onChange(withMoved(spec, list, from, to));
  };

  // Keys that follow the field, so a moved chip keeps its element (and an open menu).
  const seen = new Map<string, number>();
  const keyOf = (field: string) => {
    const n = seen.get(field) ?? 0;
    seen.set(field, n + 1);
    return `${field}#${n}`;
  };

  return (
    <ShelfFrame
      id={id}
      def={def}
      spec={spec}
      ctx={p.ctx}
      onField={(field) => p.onChange(addToShelf(spec, field, id, def, p.ctx))}
    >
      {chips.map((encoding, i) => (
        <FieldChip
          key={keyOf(encoding.field)}
          encoding={encoding}
          shelf={def}
          spec={spec}
          ctx={p.ctx}
          onChange={(next) => p.onChange(withEncoding(spec, id, i, next))}
          onRemove={() => p.onChange(removeFieldFromSpec(spec, id, i))}
          axis={
            axes && {
              shown: axes.count(spec) > 1,
              value: axes.of(spec, encoding.field),
              choices: axes.choices(spec, encoding.field),
              color: axes.color(spec, encoding.field),
              onChange: (axis) => p.onChange(axes.move(spec, encoding.field, axis)),
            }
          }
          order={
            ordered
              ? {
                  onStep: (dir) => move(i, i + dir),
                  takesDrop: dragged !== null && dragged !== i,
                  onDragStart: () => setDragged(i),
                  onDragEnd: () => setDragged(null),
                  onDrop: () => {
                    if (dragged !== null) move(dragged, i);
                    setDragged(null);
                  },
                }
              : undefined
          }
        />
      ))}
      {chips.length === 0 && def && <p className="rde-shelf-hint">{t("shelves.dropHere")}</p>}
      {ordered && (
        <span className="rde-shelf-moved" aria-live="polite" data-testid="shelf-moved">
          {moved}
        </span>
      )}
    </ShelfFrame>
  );
}
