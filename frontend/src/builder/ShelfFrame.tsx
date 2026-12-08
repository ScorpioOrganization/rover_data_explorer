import { useState, type DragEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { HelpPopover } from "../app/ui/HelpPopover";
import { showToast } from "../app/ui/Toast";
import { hasFieldDrag, readFieldDrag } from "../datatree/drag";
import { parseFieldRef } from "../model/fieldRef";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import type { ShelfDef, ShelfId } from "../views/types";
import { SHELF_NAME, markLabel } from "./shelfLogic";
import "./builder.css";

/** A valid field of a drop, else null (the data is checked with parseFieldRef, R-M2-10). */
function droppedField(e: DragEvent): string | null {
  const field = readFieldDrag(e);
  if (field === null) return null;
  try {
    parseFieldRef(field);
    return field;
  } catch {
    return null;
  }
}

/**
 * The frame of a shelf: name, "?" help and the drop target. A shelf the mark does not use (no
 * `def`) is dimmed, says so and refuses drops; a field `def.accepts` refuses is not added and its
 * reason is shown in a toast. `onField` gets every field the shelf takes.
 */
export function ShelfFrame(p: {
  id: ShelfId;
  def: ShelfDef | undefined;
  spec: ViewSpec;
  ctx: SchemaContext;
  onField(field: string): void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [over, setOver] = useState(false);
  const unused = p.def === undefined;
  const unusedText = t("shelves.unused", {
    mark: t(markLabel(p.spec)),
    shelf: t(SHELF_NAME[p.id]),
  });

  const onDragOver = (e: DragEvent) => {
    // not calling preventDefault refuses the drop
    if (unused || !hasFieldDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setOver(true);
  };

  const onDrop = (e: DragEvent) => {
    setOver(false);
    const field = droppedField(e);
    if (field === null) return;
    e.preventDefault();
    if (!p.def) {
      showToast(unusedText, "warn");
      return;
    }
    const verdict = p.def.accepts(field, p.ctx, p.spec);
    if (verdict !== true) {
      showToast(t(verdict), "warn");
      return;
    }
    p.onField(field);
  };

  return (
    <div
      role="group"
      aria-label={t(SHELF_NAME[p.id])}
      className="rde-shelf"
      data-shelf={p.id}
      data-unused={unused ? "true" : undefined}
      data-over={over ? "true" : undefined}
      onDragOver={onDragOver}
      onDragEnter={onDragOver}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <div className="rde-shelf-header">
        <span className="rde-shelf-name">{t(SHELF_NAME[p.id])}</span>
        <HelpPopover topic={`shelf.${p.id}`} />
      </div>
      <div className="rde-shelf-body">
        {p.children}
        {unused && <p className="rde-shelf-hint">{unusedText}</p>}
      </div>
    </div>
  );
}
