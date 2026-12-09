import { useCallback, useRef, useState, type DragEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { HelpPopover } from "../app/ui/HelpPopover";
import { IconButton } from "../app/ui/IconButton";
import { Popover } from "../app/ui/Popover";
import { showToast } from "../app/ui/Toast";
import { hasFieldDrag, readFieldDrag } from "../datatree/drag";
import { FieldPicker } from "../datatree/FieldPicker";
import { TIME_FIELD } from "../model/fieldRef";
import type { FieldInfo } from "../model/generated/FieldInfo";
import { parseFieldRef } from "../model/fieldRef";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import type { ShelfDef, ShelfId } from "../views/types";
import { SHELF_NAME, markLabel, shelfFieldRef } from "./shelfLogic";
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
 * reason is shown in a toast. A list of numbers stands for its element [0] (listElementRef), in
 * the check and in what `onField` gets, as for every other gesture that adds a field (R-M2-29),
 * unless the shelf takes whole lists (ShelfDef.acceptsWholeList, R-M2-33; shelfFieldRef).
 * `onField` gets every field the shelf takes. A used shelf also has a
 * "+" that picks a field from the keyboard (FieldPicker, only fields `def.accepts`), unless
 * `pick` is false (Filter has its own "+ Filter").
 */
export function ShelfFrame(p: {
  id: ShelfId;
  def: ShelfDef | undefined;
  spec: ViewSpec;
  ctx: SchemaContext;
  onField(field: string): void;
  pick?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [over, setOver] = useState(false);
  const [picking, setPicking] = useState(false);
  const header = useRef<HTMLDivElement>(null);
  const { def, ctx, spec } = p;
  const accepts = useCallback(
    (info: FieldInfo | null) =>
      def?.accepts(shelfFieldRef(def, info?.field ?? TIME_FIELD, ctx), ctx, spec) === true,
    [def, ctx, spec],
  );
  const addLabel = t("shelves.add", { shelf: t(SHELF_NAME[p.id]) });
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
    const dropped = droppedField(e);
    if (dropped === null) return;
    e.preventDefault();
    const field = shelfFieldRef(p.def, dropped, p.ctx);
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
      <div ref={header} className="rde-shelf-header">
        <span className="rde-shelf-name">{t(SHELF_NAME[p.id])}</span>
        {!unused && p.pick !== false && (
          <IconButton
            icon="add"
            size={14}
            label={addLabel}
            aria-haspopup="dialog"
            className="rde-shelf-add"
            onClick={() => setPicking(true)}
          />
        )}
        <HelpPopover topic={`shelf.${p.id}`} />
      </div>
      <Popover
        open={picking}
        onClose={() => setPicking(false)}
        anchorRef={header}
        label={addLabel}
        className="rde-shelf-picker"
      >
        <FieldPicker
          value={null}
          allowTime
          filter={accepts}
          onChange={(field) => {
            setPicking(false);
            p.onField(shelfFieldRef(def, field, ctx));
          }}
        />
      </Popover>
      <div className="rde-shelf-body">
        {p.children}
        {unused && <p className="rde-shelf-hint">{unusedText}</p>}
      </div>
    </div>
  );
}
