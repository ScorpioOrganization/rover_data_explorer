import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Chip } from "../app/ui/Chip";
import { CutStart } from "../app/ui/CutStart";
import { Popover } from "../app/ui/Popover";
import { isTime } from "../model/fieldRef";
import type { Encoding } from "../model/generated/Encoding";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import type { ShelfDef } from "../views/types";
import { ChipMenu, NUMERIC_BIN_TYPES, type ChipAxis } from "./ChipMenu";
import { stampAvailable } from "./shelfLogic";
import { TimeChipMenu } from "./TimeChipMenu";

/** Type of a dragged chip: only the shelf it comes from takes it. */
export const CHIP_MIME = "application/x-rde-chip";

export interface ChipOrder {
  /** Moves the chip one place up (-1) or down (1). */
  onStep(dir: -1 | 1): void;
  /** Another chip of this shelf is being dragged and may be dropped here. */
  takesDrop: boolean;
  onDragStart(): void;
  onDragEnd(): void;
  onDrop(): void;
}

/**
 * A field on a shelf: the name (monospace, cut at its start when there is no room; Time by its
 * label), the unit, "header stamp" when the chip uses it, the Y axis and the colour of the line when
 * the view has several axes, an x, and a click on the body opens its menu (aggregation, show as,
 * bin, axis, header stamp) when the shelf offers any of them. With `order` the chip is moved by
 * dragging it onto another chip of the shelf or with Alt+ArrowUp and Alt+ArrowDown.
 */
export function FieldChip(p: {
  encoding: Encoding;
  /** The shelf of the view type; undefined on a shelf the mark does not use. */
  shelf: ShelfDef | undefined;
  spec: ViewSpec;
  ctx: SchemaContext;
  onChange(next: Encoding): void;
  onRemove(): void;
  /** The Y axis of the field; undefined on a shelf (or a view) without axes to choose. */
  axis?: ChipAxis & {
    /** The chip shows its axis: the view has several. */
    shown: boolean;
    /** Colour of the field's line, null when it has several. */
    color: string | null;
  };
  /** Moving the chip in its shelf; undefined when there is nothing to order. */
  order?: ChipOrder;
}) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const field = p.encoding.field;
  const time = isTime(field);
  const info = time ? undefined : p.ctx.field(field);
  const name = time ? t("datatree.time") : field;
  // a chip already on stamps keeps the switch, so it can be turned off
  const stamp = p.encoding.use_stamp || stampAvailable(field, p.spec, p.ctx);
  const numeric = info !== undefined && NUMERIC_BIN_TYPES.has(info.ty);
  const hasMenu =
    time ||
    stamp ||
    p.axis !== undefined ||
    p.shelf?.aggregate === true ||
    (p.shelf?.bin === true && numeric);
  const menuLabel = t("shelves.menu.open", { field: name });
  const axisKey = p.axis?.shown && p.axis.choices.find((c) => c.axis === p.axis?.value)?.name;
  const axisName = axisKey ? t(axisKey) : null;
  // name, unit, stamp and axis as one name (the spans alone would run together without spaces)
  const accessibleName = [
    name,
    info?.unit,
    p.encoding.use_stamp ? t("shelves.headerStamp") : null,
    axisName,
  ]
    .filter(Boolean)
    .join(" ");

  // Alt+ArrowUp and Alt+ArrowDown move the chip. Keys of its open menu come here too (React events
  // follow the component tree, the menu is drawn elsewhere): not those.
  const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (!p.order || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    if (!e.currentTarget.contains(e.target as Node)) return;
    e.preventDefault();
    p.order.onStep(e.key === "ArrowUp" ? -1 : 1);
  };

  const body = (
    <>
      {axisName && p.axis?.color && (
        <span className="rde-shelf-dot" style={{ background: p.axis.color }} />
      )}
      <CutStart className={time ? undefined : "rde-mono"}>{name}</CutStart>
      {info?.unit && <span className="rde-shelf-unit">{info.unit}</span>}
      {p.encoding.use_stamp && <span className="rde-shelf-stamp">{t("shelves.headerStamp")}</span>}
      {axisName && (
        <span className="rde-shelf-axis" data-testid="chip-axis">
          {axisName}
        </span>
      )}
    </>
  );

  return (
    <span
      ref={anchor}
      className="rde-field-chip"
      data-testid="field-chip"
      draggable={p.order ? true : undefined}
      onKeyDown={onKeyDown}
      onDragStart={(e) => {
        // not a drag inside its open menu, which comes here too (see onKeyDown)
        if (!p.order || !e.currentTarget.contains(e.target as Node)) return;
        e.dataTransfer.setData(CHIP_MIME, field);
        e.dataTransfer.effectAllowed = "move";
        p.order.onDragStart();
      }}
      onDragEnd={() => p.order?.onDragEnd()}
      onDragOver={(e) => {
        // not calling preventDefault refuses the drop
        if (!p.order?.takesDrop) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }}
      onDrop={(e) => {
        if (!p.order?.takesDrop) return;
        e.preventDefault();
        e.stopPropagation(); // the shelf takes fields, not its own chips
        p.order.onDrop();
      }}
    >
      <Chip
        title={p.order ? `${name}\n${t("shelves.moveHint")}` : name}
        label={accessibleName}
        expanded={hasMenu ? open : undefined}
        onClick={hasMenu ? () => setOpen(true) : undefined}
        onRemove={p.onRemove}
        removeLabel={t("shelves.remove", { field: name })}
      >
        {body}
      </Chip>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchor}
        label={menuLabel}
        className="rde-chip-menu"
      >
        {time ? (
          <TimeChipMenu encoding={p.encoding} shelf={p.shelf} stamp={stamp} onChange={p.onChange} />
        ) : (
          <ChipMenu
            encoding={p.encoding}
            shelf={p.shelf}
            numeric={numeric}
            stamp={stamp}
            axis={p.axis}
            onChange={p.onChange}
          />
        )}
      </Popover>
    </span>
  );
}
