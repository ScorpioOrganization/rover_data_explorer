// Reading a workspace file (Export menu "Import workspace"): the file is untrusted, so every part
// is checked before it reaches the workspace store. What cannot be read is left out with a
// message; a file that is not a workspace of this version is refused as a whole.
import i18n from "../../i18n";
import type { Align } from "../../model/generated/Align";
import type { Condition } from "../../model/generated/Condition";
import type { Encoding } from "../../model/generated/Encoding";
import type { Encodings } from "../../model/generated/Encodings";
import type { Interval } from "../../model/generated/Interval";
import type { SessionSchema } from "../../model/generated/SessionSchema";
import type { TimeScope } from "../../model/generated/TimeScope";
import type { ViewKind } from "../../model/generated/ViewKind";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { Workspace } from "../../model/generated/Workspace";
import { entryOf } from "../../model/fieldRef";
import { makeSchemaContext, type SchemaContext } from "../../model/schemaContext";
import { SPEC_VERSION, normalizeAlign, specEntries } from "../../model/viewSpec";
import { getViewType } from "../../views/registry";
import { DEFAULT_WORKSPACE, WORKSPACE_VERSION } from "../stores/workspaceStore";
import { sessionWindow } from "../../model/time";

export type ImportResult =
  | {
      ok: true;
      workspace: Workspace;
      /** Entries the views and conditions use that the session does not have, first seen first. */
      missingEntries: string[];
      /** Ids of the conditions (workspace conditions, then view filters) on missing entries. */
      brokenConditions: string[];
      /** Translated lines naming the views and conditions left out because they were unreadable. */
      dropped: string[];
    }
  | { ok: false; error: "not_json" | "not_workspace" | "unsupported_version"; found?: number };

/** File name of an exported workspace: "<session name, ':' as '-'>.rde-workspace.json". */
export function workspaceFileName(sessionName: string): string {
  return `${sessionName.replaceAll(":", "-")}.rde-workspace.json`;
}

type Json = Record<string, unknown>;

const VIEW_KINDS: readonly ViewKind[] = [
  "timeseries",
  "table",
  "events",
  "summary",
  "map2d",
  "scatter",
  "bar",
  "histogram",
  "scene3d",
];
const AGGREGATES = ["mean", "min", "max", "count", "median", "sum", "first", "last"];
const TIME_FORMATS = ["clock", "since_start", "seconds_since_start"];
const ALIGN_METHODS = ["previous", "nearest", "linear"];
const COND_OPS = ["==", "!=", "<", "<=", ">", ">=", "in", "changed"];
const COND_MODES = ["highlight", "only", "exclude"];

/** Thrown inside the readers below for a part that does not have the expected shape. */
class Unreadable extends Error {}

function fail(): never {
  throw new Unreadable();
}

const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function obj(v: unknown): Json {
  return isObject(v) ? v : fail();
}
function str(v: unknown): string {
  return typeof v === "string" ? v : fail();
}
function num(v: unknown): number {
  return isNumber(v) ? v : fail();
}
/**
 * A time in ns as the server reads it (an i64): a whole number below 2^63 in size. Anything else
 * would make every save of the workspace fail with 400 invalid_request.
 */
const isNs = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && Math.abs(v) < 2 ** 63;
function ns(v: unknown): number {
  return isNs(v) ? v : fail();
}
function bool(v: unknown): boolean {
  return typeof v === "boolean" ? v : fail();
}
function oneOf<T extends string>(v: unknown, allowed: readonly string[]): T {
  return typeof v === "string" && allowed.includes(v) ? (v as T) : fail();
}
function nullable<T>(v: unknown, read: (v: unknown) => T): T | null {
  return v === null || v === undefined ? null : read(v);
}
function list<T>(v: unknown, read: (v: unknown) => T): T[] {
  return Array.isArray(v) ? v.map(read) : fail();
}

function interval(v: unknown): Interval {
  const o = obj(v);
  const t0_ns = ns(o.t0_ns);
  const t1_ns = ns(o.t1_ns);
  return t1_ns > t0_ns ? { t0_ns, t1_ns } : fail();
}

function encoding(v: unknown): Encoding {
  const o = obj(v);
  const bin = nullable(o.bin, (b) => {
    const ob = obj(b);
    if ("width" in ob) return { width: num(ob.width) };
    return { time_ns: ns(ob.time_ns) };
  });
  return {
    field: str(o.field),
    aggregate: nullable(o.aggregate, (a) => oneOf<Encoding["aggregate"] & string>(a, AGGREGATES)),
    bin,
    time_format: nullable(o.time_format, (f) =>
      oneOf<Encoding["time_format"] & string>(f, TIME_FORMATS),
    ),
    use_stamp: o.use_stamp === undefined ? false : bool(o.use_stamp),
  };
}

function encodings(v: unknown): Encodings {
  const o = obj(v);
  return {
    x: nullable(o.x, encoding),
    y: o.y === undefined ? [] : list(o.y, encoding),
    color: nullable(o.color, encoding),
    size: nullable(o.size, encoding),
    split: nullable(o.split, encoding),
    tooltip: o.tooltip === undefined ? [] : list(o.tooltip, encoding),
  };
}

function align(v: unknown): Align {
  const o = obj(v);
  return {
    base: str(o.base),
    method: oneOf<Align["method"]>(o.method, ALIGN_METHODS),
    tolerance_s: nullable(o.tolerance_s, num),
  };
}

function timeScope(v: unknown): TimeScope {
  const o = obj(v);
  if (o.scope === "global") return { scope: "global" };
  if (o.scope === "pinned") return { scope: "pinned", ...interval(o) };
  return fail();
}

type Scalar = number | string | boolean;
function scalar(v: unknown): Scalar {
  return typeof v === "string" || typeof v === "boolean" || isNumber(v) ? v : fail();
}

function condition(v: unknown): Condition {
  const o = obj(v);
  const e = obj(o.expr);
  let expr: Condition["expr"];
  if (e.type === "compare") {
    expr = {
      type: "compare",
      field: str(e.field),
      op: oneOf<Extract<Condition["expr"], { type: "compare" }>["op"]>(e.op, COND_OPS),
      value: nullable(e.value, (x) => (Array.isArray(x) ? x.map(scalar) : scalar(x))),
    };
  } else if (e.type === "in_area") {
    expr = {
      type: "in_area",
      x: str(e.x),
      y: str(e.y),
      x0: num(e.x0),
      x1: num(e.x1),
      y0: num(e.y0),
      y1: num(e.y1),
    };
  } else {
    return fail();
  }
  const minDuration = nullable(o.min_duration_s, num);
  return {
    id: str(o.id),
    expr,
    min_duration_s: minDuration !== null && minDuration < 0 ? fail() : minDuration,
    mode: oneOf<Condition["mode"]>(o.mode, COND_MODES),
    enabled: o.enabled === undefined ? true : bool(o.enabled),
  };
}

/** A label of a part for the dropped list: its title, else its id, else its position. */
function partName(v: unknown, index: number): string {
  const o = isObject(v) ? v : {};
  if (typeof o.title === "string" && o.title.trim() !== "") return `"${o.title.trim()}"`;
  if (typeof o.id === "string" && o.id !== "") return o.id;
  return `#${index + 1}`;
}

/** The conditions of `raw` that can be read; others and repeated ids go to `dropped`. */
function readConditions(raw: unknown[], dropped: string[]): Condition[] {
  const out: Condition[] = [];
  const ids = new Set<string>();
  raw.forEach((v, i) => {
    try {
      const c = condition(v);
      if (ids.has(c.id)) fail();
      ids.add(c.id);
      out.push(c);
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      dropped.push(i18n.t("persistence.import.droppedCondition", { name: partName(v, i) }));
    }
  });
  return out;
}

/** A view of the file, or Unreadable; `spec_version` is checked by the caller. */
function view(v: unknown, dropped: string[]): ViewSpec {
  const o = obj(v);
  const style = o.style === undefined || o.style === null ? {} : obj(o.style);
  return {
    spec_version: SPEC_VERSION,
    id: str(o.id) || fail(),
    kind: oneOf<ViewKind>(o.kind, VIEW_KINDS),
    title: o.title === undefined ? "" : str(o.title),
    encodings: encodings(o.encodings),
    align: nullable(o.align, align),
    filters: readConditions(o.filters === undefined ? [] : list(o.filters, (f) => f), dropped),
    ignore_workspace_conditions:
      o.ignore_workspace_conditions === undefined ? false : bool(o.ignore_workspace_conditions),
    time: o.time === undefined ? { scope: "global" } : timeScope(o.time),
    style,
  };
}

/**
 * The spec as a load leaves it: the type's keepStyleValid (style keys of fields no longer on the
 * view removed) and an align that fits its fields (normalizeAlign). A keepStyleValid that throws
 * on a style it cannot read leaves the view with an empty style.
 */
export function keepViewValid(spec: ViewSpec, ctx: SchemaContext): ViewSpec {
  const type = getViewType(spec.kind);
  let kept: ViewSpec;
  try {
    kept = type?.keepStyleValid?.(spec, ctx) ?? spec;
  } catch {
    kept = { ...spec, style: {} };
  }
  return normalizeAlign(kept, ctx.schema);
}

/** The workspace with every view through keepViewValid (a saved one before it is loaded). */
export function keepWorkspaceValid(ws: Workspace, ctx: SchemaContext): Workspace {
  return {
    ...ws,
    views: ws.views.map((v) => keepViewValid({ ...v, style: v.style ?? {} }, ctx)),
  };
}

/** Entries of a condition's fields. */
function conditionEntries(c: Condition): string[] {
  const fields = c.expr.type === "compare" ? [c.expr.field] : [c.expr.x, c.expr.y];
  return fields.map(entryOf).filter((e): e is string => e !== null);
}

/**
 * Reads a workspace file for the open session `sessionKey`: its session key becomes `sessionKey`,
 * its name "default", a window or playhead outside the session is dropped, views and conditions
 * that cannot be read are left out (listed in `dropped`), and the rest is kept valid as a load
 * does (keepViewValid).
 */
export function importWorkspace(
  text: string,
  schema: SessionSchema,
  sessionKey: string,
): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "not_json" };
  }
  if (!isObject(parsed) || !isNumber(parsed.workspace_version)) {
    return { ok: false, error: "not_workspace" };
  }
  if (parsed.workspace_version !== WORKSPACE_VERSION) {
    return { ok: false, error: "unsupported_version", found: parsed.workspace_version };
  }
  const rawViews = parsed.views;
  const rawConditions = parsed.conditions;
  if (!Array.isArray(rawViews) || !Array.isArray(rawConditions)) {
    return { ok: false, error: "not_workspace" };
  }
  const otherVersion = rawViews.find(
    (v) => isObject(v) && isNumber(v.spec_version) && v.spec_version !== SPEC_VERSION,
  ) as Json | undefined;
  if (otherVersion) {
    return { ok: false, error: "unsupported_version", found: otherVersion.spec_version as number };
  }

  const ctx = makeSchemaContext(schema);
  const dropped: string[] = [];
  const views: ViewSpec[] = [];
  const viewIds = new Set<string>();
  rawViews.forEach((v, i) => {
    try {
      const spec = view(v, dropped);
      if (viewIds.has(spec.id)) fail();
      viewIds.add(spec.id);
      views.push(keepViewValid(spec, ctx));
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      dropped.push(i18n.t("persistence.import.droppedView", { name: partName(v, i) }));
    }
  });
  const conditions = readConditions(rawConditions, dropped);

  // the session as WorkspaceScreen sets it (sessionWindow)
  const { t0_ns: t0, t1_ns: t1 } = sessionWindow(schema.start_ns, schema.end_ns);
  let window: Interval | null = null;
  try {
    const w = nullable(parsed.window, interval);
    if (w && w.t0_ns >= t0 && w.t1_ns <= t1) window = w;
  } catch (e) {
    if (!(e instanceof Unreadable)) throw e;
    // times the server would refuse (not whole ns) are named; other unreadable windows are not
    const o = isObject(parsed.window) ? parsed.window : {};
    if ((isNumber(o.t0_ns) && !isNs(o.t0_ns)) || (isNumber(o.t1_ns) && !isNs(o.t1_ns))) {
      dropped.push(i18n.t("persistence.import.droppedWindow"));
    }
  }
  const p = parsed.playhead_ns;
  if (isNumber(p) && !isNs(p)) dropped.push(i18n.t("persistence.import.droppedPlayhead"));
  // the window's end is outside
  const playhead = isNs(p) && p >= t0 && p <= schema.end_ns ? p : null;

  const workspace: Workspace = {
    workspace_version: WORKSPACE_VERSION,
    name: DEFAULT_WORKSPACE,
    session_key: sessionKey,
    layout: isObject(parsed.layout) ? parsed.layout : null,
    views,
    conditions,
    window,
    playhead_ns: playhead,
    // the revision of the file is not the one of this session: the autosave sets that
    revision: 0,
  };

  const known = (entry: string) => ctx.topic(entry) !== undefined;
  // a Set keeps the first seen order and stays linear on a large file
  const missing = new Set<string>();
  const note = (entry: string) => {
    if (!known(entry)) missing.add(entry);
  };
  for (const v of views) specEntries(v).forEach(note);
  for (const c of conditions) conditionEntries(c).forEach(note);
  const allConditions = [...conditions, ...views.flatMap((v) => v.filters)];
  const brokenConditions = allConditions
    .filter((c) => conditionEntries(c).some((e) => !known(e)))
    .map((c) => c.id);

  return { ok: true, workspace, missingEntries: [...missing], brokenConditions, dropped };
}
