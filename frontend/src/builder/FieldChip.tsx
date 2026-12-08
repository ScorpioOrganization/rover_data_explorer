import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Chip } from "../app/ui/Chip";
import { Popover } from "../app/ui/Popover";
import { isTime } from "../model/fieldRef";
import type { Encoding } from "../model/generated/Encoding";
import type { ViewSpec } from "../model/generated/ViewSpec";
import type { SchemaContext } from "../model/schemaContext";
import type { ShelfDef } from "../views/types";
import { ChipMenu, NUMERIC_BIN_TYPES } from "./ChipMenu";
import { stampAvailable } from "./shelfLogic";
import { TimeChipMenu } from "./TimeChipMenu";

/**
 * A field on a shelf: the name (monospace; Time by its label), the unit, "header stamp" when the
 * chip uses it, an x, and a click on the body opens its menu (aggregation, show as, bin, header
 * stamp) when the shelf offers any of them.
 */
export function FieldChip(p: {
  encoding: Encoding;
  /** The shelf of the view type; undefined on a shelf the mark does not use. */
  shelf: ShelfDef | undefined;
  spec: ViewSpec;
  ctx: SchemaContext;
  onChange(next: Encoding): void;
  onRemove(): void;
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
    time || stamp || p.shelf?.aggregate === true || (p.shelf?.bin === true && numeric);
  const menuLabel = t("shelves.menu.open", { field: name });

  return (
    <span ref={anchor} className="rde-field-chip" data-testid="field-chip">
      <Chip
        onClick={hasMenu ? () => setOpen(true) : undefined}
        label={menuLabel}
        title={name}
        onRemove={p.onRemove}
      >
        <span className={time ? undefined : "rde-mono"}>{name}</span>
        {info?.unit && <span className="rde-shelf-unit">{info.unit}</span>}
        {p.encoding.use_stamp && (
          <span className="rde-shelf-stamp">{t("shelves.headerStamp")}</span>
        )}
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
            onChange={p.onChange}
          />
        )}
      </Popover>
    </span>
  );
}
