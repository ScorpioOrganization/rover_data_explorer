import {
  columnFilteringFeature,
  createFilteredRowModel,
  createSortedRowModel,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type ColumnDef,
  type ColumnFiltersState,
  type SortingState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Table, Vector } from "apache-arrow";
import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { useTimeStore } from "../../app/stores/timeStore";
import { Icon } from "../../app/ui/icons";
import { TextInput } from "../../app/ui/TextInput";
import { useViewData } from "../../data/useViewData";
import type { FieldInfo } from "../../model/generated/FieldInfo";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { formatClock, formatSinceStart, type TimeMode } from "../../model/time";
import { emptyReason } from "../common/emptyReason";
import { ViewEmptyState } from "../common/ViewEmptyState";
import type { RendererProps } from "../types";
import { parseColumnFilter } from "./columnFilter";
import { formatCell } from "./formatValue";
import { nearestRow } from "./nearest";
import { RecordDrawer, type RecordRef } from "./RecordDrawer";
import {
  dataColumns,
  picksColumns,
  readStyle,
  tableEntry,
  withStyle,
  type TableStyle,
} from "./style";
import "./table.css";

/** Height of a body row in CSS pixels (the virtualizer places rows by it). */
const ROW_HEIGHT_PX = 24;
/** Rows drawn above and below the visible ones, so fast scrolling shows no blank rows. */
const OVERSCAN_ROWS = 10;
/** Height of the header (names and filters) before it is measured, CSS pixels. */
const HEADER_ESTIMATE_PX = 56;
/** Leading columns of a Table result (interfaces.md "Query result layouts"). */
const LEAD = new Set(["t_ns", "stamp_ns", "row", "parent_row", "idx"]);
/** Grid track of each column kind. */
const TRACK = {
  // up to "T+00:01:40.100" (14 monospace characters) without an ellipsis
  time: "minmax(110px, 136px)",
  index: "minmax(56px, 64px)",
  data: "minmax(110px, 1fr)",
} as const;

// The table's features: sorting and column filters, both processed here (no manual mode).
const features = tableFeatures({
  columnFilteringFeature,
  filteredRowModel: createFilteredRowModel(),
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
});

type Pred = (v: unknown) => boolean;
/** A grid row: the index of its row in the result. */
type RowRef = { i: number };

/** A column of the grid: a time column, the element index of a child table, or a data column. */
interface Col {
  /** The result column name. */
  id: string;
  kind: "time" | "index" | "data";
  /** Header text. */
  label: string;
  /** Header tooltip: the FieldRef and unit of a data column. */
  title?: string;
  info?: FieldInfo;
  /** The cell value of result row `i`, undefined for null. */
  get(i: number): unknown;
  text(v: unknown): string;
  sortable: boolean;
}

/** A cell of an Arrow column: Int64 times as numbers, null as undefined. */
function reader(vector: Vector | null, asNumber: boolean): (i: number) => unknown {
  if (!vector) return () => undefined;
  return (i) => {
    const v: unknown = vector.get(i);
    if (v === null || v === undefined) return undefined;
    return asNumber && typeof v === "bigint" ? Number(v) : v;
  };
}

/** A cell value for sorting and filtering: NaN reads as missing, so it sorts last. */
function sortValue(v: unknown): unknown {
  return typeof v === "number" && Number.isNaN(v) ? undefined : v;
}

/** Ascending order of two cell values (numbers, bigints, text, bools; never NaN, see sortValue). */
function compareValues(a: unknown, b: unknown): number {
  const x = a as number;
  const y = b as number;
  return x < y ? -1 : x > y ? 1 : 0;
}

const isList = (ty: FieldInfo["ty"] | undefined) =>
  ty === "float_list" || ty === "int_list" || ty === "text_list";

/** The columns shown: t_ns, stamp_ns of a topic with stamps, idx of a child table, then data. */
function buildColumns(
  table: Table,
  spec: ViewSpec,
  ctx: SchemaContext,
  entry: string,
  style: TableStyle,
  utc: boolean,
  mode: TimeMode,
  t: (key: string) => string,
): Col[] {
  const names = table.schema.fields.map((f) => f.name);
  const has = (name: string) => names.includes(name);
  const format = ctx.topic(entry)?.format ?? "";
  const time = (id: string, label: string): Col => ({
    id,
    kind: "time",
    label,
    get: reader(table.getChild(id), true),
    // the time mode of the timeline (a table has no Time chip), with milliseconds
    text: (v) =>
      typeof v !== "number"
        ? ""
        : mode === "since_start"
          ? formatSinceStart(v, ctx.startNs, 1e6)
          : formatClock(v, utc, 1e6),
    sortable: true,
  });
  const cols: Col[] = [time("t_ns", t("table.column.time"))];
  if (has("stamp_ns") && ctx.topic(entry)?.has_stamp) {
    cols.push(time("stamp_ns", t("table.column.stamp")));
  }
  if (has("parent_row") && has("idx")) {
    cols.push({
      id: "idx",
      kind: "index",
      label: t("table.column.index"),
      get: reader(table.getChild("idx"), true),
      text: (v) => (v === undefined ? "" : String(v)),
      sortable: true,
    });
  }
  const known = new Map(dataColumns(spec, ctx).map((c) => [c.name, c.field]));
  const data = names.filter((n) => !LEAD.has(n));
  // with Y fields the Y shelf is the column list; style.columns only picks without them
  const pick = picksColumns(spec) ? style.columns : undefined;
  const shown = pick ? pick.filter((n) => data.includes(n)) : data;
  for (const name of shown) {
    const info = known.get(name);
    cols.push({
      id: name,
      kind: "data",
      label: name,
      title: info ? [info.field, info.unit].filter(Boolean).join(", ") : undefined,
      info,
      get: reader(table.getChild(name), false),
      text: (v) => formatCell(v, info, format),
      sortable: !isList(info?.ty),
    });
  }
  return cols;
}

/** The filter predicates of the style per shown data column, and the columns whose text is bad. */
function columnFilters(
  cols: Col[],
  style: TableStyle,
): { state: ColumnFiltersState; errors: Map<string, string> } {
  const state: ColumnFiltersState = [];
  const errors = new Map<string, string>();
  for (const c of cols) {
    const text = style.filters?.[c.id];
    if (c.kind !== "data" || text === undefined || text.trim() === "") continue;
    const p = parseColumnFilter(text, c.info?.ty ?? "text", c.info?.enum_labels ?? undefined);
    if (typeof p === "function") state.push({ id: c.id, value: p });
    else errors.set(c.id, p.error);
  }
  return { state, errors };
}

/**
 * Draws a table view: the records of one topic in the window, sortable and filtered per column
 * (both kept in the style), virtual rows, the truncation note and the raw record drawer.
 */
export function TableRenderer({ spec, ctx, width, height, onChange }: RendererProps<ViewSpec>) {
  const { t, i18n } = useTranslation();
  const data = useViewData(spec);
  // While another kind's result is still shown (the query of the new kind loads), show nothing.
  const isTable = data.meta?.kind === "table";
  const table = isTable ? data.table : null;
  const meta = isTable ? data.meta : null;
  const [record, setRecord] = useState<RecordRef | null>(null);

  const reason = emptyReason(spec, ctx, meta, table?.numRows ?? 0, data.error);
  if (reason) return <ViewEmptyState reason={reason} spec={spec} onChange={onChange} />;

  const entry = meta?.baseEntry || tableEntry(spec, ctx) || "";
  const number = new Intl.NumberFormat(i18n.language);
  return (
    <div className="rde-table-view" data-rows={table ? table.numRows : undefined}>
      {meta?.truncated && (
        <div className="rde-table-note" role="status">
          {t("table.truncated", {
            shown: number.format(table?.numRows ?? 0),
            total: number.format(meta.totalRows),
          })}
        </div>
      )}
      {table && (
        <TableGrid
          table={table}
          entry={entry}
          spec={spec}
          ctx={ctx}
          width={width}
          height={height}
          onChange={onChange}
          onOpen={setRecord}
        />
      )}
      <RecordDrawer record={record} onClose={() => setRecord(null)} />
    </div>
  );
}

function TableGrid(p: {
  table: Table;
  entry: string;
  spec: ViewSpec;
  ctx: SchemaContext;
  width: number;
  height: number;
  onChange(next: ViewSpec): void;
  onOpen(r: RecordRef): void;
}) {
  const { t } = useTranslation();
  const { table, entry, spec, ctx, onChange } = p;
  const utc = useTimeStore((s) => s.utc);
  const mode = useTimeStore((s) => s.timeMode);
  const playheadNs = useTimeStore((s) => s.playheadNs);
  const setHover = useTimeStore((s) => s.setHover);
  const style = useMemo(() => readStyle(spec.style), [spec.style]);

  const cols = useMemo(
    () => buildColumns(table, spec, ctx, entry, style, utc, mode, t),
    [table, spec, ctx, entry, style, utc, mode, t],
  );
  const filters = useMemo(() => columnFilters(cols, style), [cols, style]);
  const sorting: SortingState = useMemo(() => {
    const s = style.sort;
    return s && cols.some((c) => c.id === s.column && c.sortable)
      ? [{ id: s.column, desc: s.desc }]
      : [];
  }, [cols, style]);

  const columns = useMemo(
    (): ColumnDef<typeof features, RowRef>[] =>
      cols.map((c) => ({
        id: c.id,
        accessorFn: (r: RowRef) => sortValue(c.get(r.i)),
        enableSorting: c.sortable,
        sortUndefined: "last",
        sortFn: (a, b, id) => compareValues(a.getValue(id), b.getValue(id)),
        filterFn: (row, id, pred: Pred) => pred(row.getValue(id) ?? null),
      })),
    [cols],
  );
  const rowsData = useMemo(
    (): RowRef[] => Array.from({ length: table.numRows }, (_, i) => ({ i })),
    [table],
  );
  const grid = useTable({
    features,
    columns,
    data: rowsData,
    getRowId: (r: RowRef) => String(r.i),
    state: { sorting, columnFilters: filters.state },
  });
  const rows = grid.getRowModel().rows;

  // The record behind a result row: the main row, or for a child table its parent row.
  const recordRow = useMemo(
    () => reader(table.getChild("parent_row") ?? table.getChild("row"), true),
    [table],
  );
  // t_ns is always the first column
  const timeOf = (cols[0] as Col).get;

  const scrollEl = useRef<HTMLDivElement>(null);
  const headerEl = useRef<HTMLDivElement>(null);
  const [headerPx, setHeaderPx] = useState(HEADER_ESTIMATE_PX);
  useLayoutEffect(() => {
    const h = headerEl.current?.offsetHeight;
    if (h && h !== headerPx) setHeaderPx(h);
  }, [cols, headerPx]);
  // The virtualizer's functions read its live state, which the React Compiler cannot memoize;
  // the app does not use the compiler, so this rule's warning does not apply.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollEl.current,
    estimateSize: () => ROW_HEIGHT_PX,
    overscan: OVERSCAN_ROWS,
    scrollMargin: headerPx,
    initialRect: { width: p.width, height: p.height },
  });

  // t_ns of every result row, read once per result for the playhead search.
  const times = useMemo(() => {
    const out = new Float64Array(table.numRows);
    for (let i = 0; i < out.length; i++) {
      const ns = timeOf(i);
      out[i] = typeof ns === "number" ? ns : Number.NaN;
    }
    return out;
  }, [table, timeOf]);
  const order = useMemo(() => Int32Array.from(rows, (r) => r.original.i), [rows]);
  // The server sends rows in t_ns order and a filter keeps that order: a binary search, unless
  // the rows are sorted by another column.
  const timeOrder: 1 | -1 | 0 =
    sorting.length === 0 ? 1 : sorting[0]?.id === "t_ns" ? (sorting[0].desc ? -1 : 1) : 0;
  // The position (in the rows shown) of the row nearest the playhead.
  const playheadPos = useMemo(
    () => (playheadNs === null ? null : nearestRow(times, order, playheadNs, timeOrder)),
    [times, order, playheadNs, timeOrder],
  );

  // The keyboard's row (a position in the rows shown); the grid is one tab stop.
  const [activeRaw, setActive] = useState(0);
  const active = Math.min(activeRaw, Math.max(0, rows.length - 1));
  const idBase = useId();
  const rowId = (pos: number) => `${idBase}-row-${pos}`;
  const pageRows = Math.max(1, Math.floor(p.height / ROW_HEIGHT_PX) - 1);
  const moveTo = (pos: number) => {
    const next = Math.min(Math.max(pos, 0), rows.length - 1);
    if (next < 0) return;
    setActive(next);
    virtualizer.scrollToIndex(next, { align: "auto" });
  };
  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // keys typed in a filter input or on a sort button are theirs
    if (e.target !== e.currentTarget || rows.length === 0) return;
    const step: Record<string, number> = {
      ArrowDown: active + 1,
      ArrowUp: active - 1,
      PageDown: active + pageRows,
      PageUp: active - pageRows,
      Home: 0,
      End: rows.length - 1,
    };
    if (e.key in step) {
      e.preventDefault();
      moveTo(step[e.key] as number);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault(); // Space would scroll the grid
      const row = rows[active];
      if (row) open(row.original.i);
    }
  };

  const template: CSSProperties = {
    gridTemplateColumns: cols.map((c) => TRACK[c.kind]).join(" "),
  };
  const sortOf = (id: string) => sorting.find((s) => s.id === id);
  const toggleSort = (id: string) => {
    const now = sortOf(id);
    const next: TableStyle["sort"] = !now
      ? { column: id, desc: false }
      : !now.desc
        ? { column: id, desc: true }
        : undefined;
    onChange(withStyle(spec, { sort: next }));
  };
  const setFilter = (id: string, text: string) => {
    const next = { ...(style.filters ?? {}) };
    if (text.trim() === "") delete next[id];
    else next[id] = text;
    onChange(withStyle(spec, { filters: next }));
  };
  const open = (i: number) => {
    const row = recordRow(i);
    if (typeof row === "number" && entry) p.onOpen({ entry, row });
  };

  return (
    <div
      ref={scrollEl}
      className="rde-table-scroll"
      role="grid"
      tabIndex={0}
      aria-rowcount={rows.length + 1}
      aria-activedescendant={rows.length > 0 ? rowId(active) : undefined}
      onKeyDown={onGridKey}
    >
      <div ref={headerEl} className="rde-table-header" role="rowgroup">
        <div className="rde-table-row" role="row" aria-rowindex={1} style={template}>
          {cols.map((c) => {
            const s = sortOf(c.id);
            const error = filters.errors.get(c.id);
            return (
              <div
                key={c.id}
                role="columnheader"
                className="rde-table-th"
                data-column={c.id}
                aria-sort={s ? (s.desc ? "descending" : "ascending") : undefined}
              >
                <button
                  type="button"
                  className="rde-table-sort"
                  title={c.title ?? (c.sortable ? t("table.sortBy", { column: c.label }) : c.label)}
                  disabled={!c.sortable}
                  onClick={() => toggleSort(c.id)}
                >
                  <span className="rde-table-th-label">{c.label}</span>
                  {s && (
                    <span className="rde-table-sort-dir" data-desc={s.desc ? "true" : "false"}>
                      <Icon name="chevron-down" size={12} />
                    </span>
                  )}
                </button>
                {c.kind === "data" && (
                  <TextInput
                    mono
                    className="rde-table-filter"
                    label={t("table.filterOf", { column: c.label })}
                    placeholder={t("table.filterPlaceholder")}
                    value={style.filters?.[c.id] ?? ""}
                    aria-invalid={error ? true : undefined}
                    title={error ? t(error) : undefined}
                    onChange={(text) => setFilter(c.id, text)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div
        className="rde-table-body"
        role="rowgroup"
        style={{ height: virtualizer.getTotalSize() }}
        onMouseLeave={() => setHover(null)}
      >
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          const i = row.original.i;
          const ns = timeOf(i);
          return (
            <div
              key={row.id}
              id={rowId(item.index)}
              role="row"
              aria-rowindex={item.index + 2}
              aria-selected={item.index === active}
              className="rde-table-row rde-table-tr"
              data-table-row=""
              data-playhead={item.index === playheadPos ? "true" : undefined}
              style={{
                ...template,
                height: ROW_HEIGHT_PX,
                transform: `translateY(${item.start - virtualizer.options.scrollMargin}px)`,
              }}
              onMouseEnter={() => setHover(typeof ns === "number" ? ns : null)}
              onMouseLeave={() => setHover(null)}
              onClick={() => {
                setActive(item.index);
                open(i);
              }}
            >
              {cols.map((c) => (
                <div
                  key={c.id}
                  role="gridcell"
                  className="rde-table-td rde-mono"
                  data-kind={c.kind}
                >
                  {c.text(c.get(i))}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
