// Client of the RDE server REST API (/api/v1, docs/api.md). One function per endpoint. Arrow
// responses are decoded with tableFromIPC. A failed request throws ApiError; the UI shows
// t("errors.<code>") (errorText), never the message of the server.
import { tableFromIPC, type Table } from "apache-arrow";
import type { BindResult } from "../model/generated/BindResult";
import type { ConditionResult } from "../model/generated/ConditionResult";
import type { ConditionsRequest } from "../model/generated/ConditionsRequest";
import type { ExportFormat } from "../model/generated/ExportFormat";
import type { ExportRequest } from "../model/generated/ExportRequest";
import type { IngestReport } from "../model/generated/IngestReport";
import type { Interval } from "../model/generated/Interval";
import type { QueryRequest } from "../model/generated/QueryRequest";
import type { RecordTree } from "../model/generated/RecordTree";
import type { SceneJoints } from "../model/generated/SceneJoints";
import type { SceneOverlays } from "../model/generated/SceneOverlays";
import type { SessionSchema } from "../model/generated/SessionSchema";
import type { SessionSummary } from "../model/generated/SessionSummary";
import type { VoxelInfo } from "../model/generated/VoxelInfo";
import type { VoxelProbe } from "../model/generated/VoxelProbe";
import type { Workspace } from "../model/generated/Workspace";

const BASE = "/api/v1";

/**
 * A failed request. `code` is the `error.code` of the server's JSON body; "unknown" when the body
 * has none, "network" (status 0) when the server could not be reached.
 */
export class ApiError extends Error {
  status: number;
  code: string;
  /** `error.details` of the body: machine readable facts of some codes (docs/api.md "Errors"). */
  details: Record<string, unknown> | undefined;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface Health {
  status: string;
  version: string;
  /** The data folder of the server, shown by the session picker. */
  data_dir: string;
}

/** Whether the same request may well be answered a moment later: a lost connection or a 5xx. */
export function isTransient(e: unknown): boolean {
  // status 0 is also used for errors of the client side (unsupported_version, unknown): only
  // "network" means the server could not be reached.
  return e instanceof ApiError && (e.code === "network" || e.status >= 500);
}

function isAbort(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { name?: unknown }).name === "AbortError";
}

async function errorOf(response: Response): Promise<ApiError> {
  let code = "unknown";
  let message = `HTTP ${response.status}`;
  let details: Record<string, unknown> | undefined;
  try {
    const body = (await response.json()) as {
      error?: { code?: unknown; message?: unknown; details?: unknown };
    };
    if (typeof body.error?.code === "string") code = body.error.code;
    if (typeof body.error?.message === "string") message = body.error.message;
    const d = body.error?.details;
    if (typeof d === "object" && d !== null && !Array.isArray(d)) {
      details = d as Record<string, unknown>;
    }
  } catch (e) {
    if (isAbort(e)) throw e;
    // not JSON: keep "unknown"
  }
  return new ApiError(response.status, code, message, details);
}

/** What the network gives; a failure of it is ApiError "network", an abort stays one. */
async function received<T>(answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (e) {
    if (isAbort(e)) throw e;
    throw new ApiError(0, "network", e instanceof Error ? e.message : String(e));
  }
}

/**
 * fetch with the API error rules: non 2xx -> ApiError, network failure -> ApiError "network". The
 * body comes later and can fail too: read it with bytesOf, jsonOf or received.
 */
async function call(path: string, init?: RequestInit): Promise<Response> {
  // Without init, fetch gets the URL alone (as a plain GET does).
  const response = await received(init ? fetch(BASE + path, init) : fetch(BASE + path));
  if (!response.ok) throw await errorOf(response);
  return response;
}

function jsonInit(method: string, body: unknown, signal?: AbortSignal): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  };
}

const bytesOf = (response: Response) => received(response.arrayBuffer());

// parsed on its own: a body that is not JSON is no network failure
const jsonOf = async <T>(response: Response) => JSON.parse(await received(response.text())) as T;

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  return jsonOf<T>(await call(path, init));
}

async function arrow(path: string, init?: RequestInit): Promise<Table> {
  const response = await call(path, init);
  return tableFromIPC(new Uint8Array(await bytesOf(response)));
}

const session = (key: string) => `/sessions/${encodeURIComponent(key)}`;

/** A query string; numbers (ns times, counts) are sent as integers. */
function query(params: Record<string, string | number>): string {
  const parts = Object.entries(params).map(([k, v]) => {
    const text = typeof v === "number" ? String(Math.round(v)) : v;
    return `${k}=${encodeURIComponent(text)}`;
  });
  return `?${parts.join("&")}`;
}

/** GET /health. */
export function getHealth(): Promise<Health> {
  return json<Health>("/health");
}

/** GET /sessions, sorted by relative_path. */
export function listSessions(): Promise<SessionSummary[]> {
  return json<SessionSummary[]>("/sessions");
}

/** POST /sessions/{key}/ingest: queues an ingest; progress comes on the events socket. */
export async function startIngest(key: string): Promise<void> {
  await call(`${session(key)}/ingest`, { method: "POST" });
}

/** DELETE /sessions/{key}/cache: removes the cache, saved workspaces included. */
export async function removeFromCache(key: string): Promise<void> {
  await call(`${session(key)}/cache`, { method: "DELETE" });
}

/** GET /sessions/{key}/schema. */
export function getSchema(key: string): Promise<SessionSchema> {
  return json<SessionSchema>(`${session(key)}/schema`);
}

/** GET /sessions/{key}/report. */
export function getReport(key: string): Promise<IngestReport> {
  return json<IngestReport>(`${session(key)}/report`);
}

/** POST /sessions/{key}/query: the data of one view as an Arrow table with rde.* metadata. */
export function queryView(key: string, req: QueryRequest, signal?: AbortSignal): Promise<Table> {
  return arrow(`${session(key)}/query`, jsonInit("POST", req, signal));
}

/** POST /sessions/{key}/conditions: matched intervals per condition, plus @keep and @highlight. */
export function evaluateConditions(
  key: string,
  req: ConditionsRequest,
  signal?: AbortSignal,
): Promise<ConditionResult[]> {
  return json<ConditionResult[]>(`${session(key)}/conditions`, jsonInit("POST", req, signal));
}

/** GET /sessions/{key}/records: rows of one entry in [t0, t1), paged. */
export function getRecords(
  key: string,
  p: { entry: string; t0: number; t1: number; limit: number; offset: number },
): Promise<Table> {
  return arrow(`${session(key)}/records${query(p)}`);
}

/** GET /sessions/{key}/record: one record as a value tree. */
export function getRecord(key: string, entry: string, row: number): Promise<RecordTree> {
  return json<RecordTree>(`${session(key)}/record${query({ entry, row })}`);
}

/** GET /sessions/{key}/availability: per entry and bin, sample count and covered share. */
export function getAvailability(
  key: string,
  entries: string[],
  window: Interval,
  bins: number,
  signal?: AbortSignal,
): Promise<Table> {
  // Entries joined with plain commas (each name encoded on its own).
  const list = entries.map(encodeURIComponent).join(",");
  const rest = query({ t0: window.t0_ns, t1: window.t1_ns, bins }).slice(1);
  return arrow(`${session(key)}/availability?entries=${list}&${rest}`, { signal });
}

/** GET /sessions/{key}/timeline-events: state bands, counter markers, gaps of the window. */
export function getTimelineEvents(
  key: string,
  window: Interval,
  signal?: AbortSignal,
): Promise<Table> {
  const q = query({ t0: window.t0_ns, t1: window.t1_ns });
  return arrow(`${session(key)}/timeline-events${q}`, { signal });
}

/**
 * GET /sessions/{key}/scene/pose: the robot poses of the window in the ROS map frame (t_ns, x, y,
 * z, qx, qy, qz, qw, c, the value of the color field, and segment, which counts up where the
 * track breaks).
 */
export function fetchScenePose(
  key: string,
  p: { entry: string; window: Interval; maxPoints: number; color?: string },
  signal?: AbortSignal,
): Promise<Table> {
  const q = query({
    entry: p.entry,
    t0: p.window.t0_ns,
    t1: p.window.t1_ns,
    max_points: p.maxPoints,
    ...(p.color === undefined ? {} : { color: p.color }),
  });
  return arrow(`${session(key)}/scene/pose${q}`, { signal });
}

/** GET /sessions/{key}/scene/joints: the joints at t; null before the first message. */
export function fetchSceneJoints(
  key: string,
  entry: string,
  t: number,
  signal?: AbortSignal,
): Promise<SceneJoints | null> {
  return json<SceneJoints | null>(`${session(key)}/scene/joints${query({ entry, t })}`, { signal });
}

/** GET /sessions/{key}/scene/overlays: the goals and planned paths at t. */
export function fetchSceneOverlays(
  key: string,
  t: number,
  poseEntry: string,
  signal?: AbortSignal,
): Promise<SceneOverlays> {
  const q = query({ t, pose_entry: poseEntry });
  return json<SceneOverlays>(`${session(key)}/scene/overlays${q}`, { signal });
}

const voxels = (key: string, entry: string) =>
  `${session(key)}/voxels/${encodeURIComponent(entry)}`;

/** GET /sessions/{key}/voxels/{entry}/info: levels of detail, extent and valid times of the map. */
export function fetchVoxelInfo(
  key: string,
  entry: string,
  signal?: AbortSignal,
): Promise<VoxelInfo> {
  return json<VoxelInfo>(`${voxels(key, entry)}/info`, { signal });
}

export interface VoxelStateRequest {
  /** ns; a bigint, because the voxel endpoints tell times apart that are one double. */
  t: bigint | "final";
  lod: number;
  /** Meters in the renderer's Y-up world. */
  crop?: VoxelInfo["extent"];
  /** "inside" when left out. */
  cropMode?: "inside" | "outside";
  /** Only voxels first seen in these seconds of their segment, from <= s < to; not with "final". */
  seen?: { from: number; to: number };
}

export interface VoxelState {
  /** FULL groups (docs/data-formats.md "Voxel stream"). */
  full: ArrayBuffer;
  /** The last update the map holds. */
  tNs: bigint;
  session: number;
  sequence: number;
  /** Voxel edge in meters. */
  resolution: number;
  lod: number;
  voxels: number;
}

/** GET /sessions/{key}/voxels/{entry}/state: the map at a time. */
export async function fetchVoxelState(
  key: string,
  entry: string,
  r: VoxelStateRequest,
  signal?: AbortSignal,
): Promise<VoxelState> {
  const q = query({
    t: String(r.t),
    lod: r.lod,
    // as text: numbers are rounded
    ...(r.crop && { crop: [...r.crop.min, ...r.crop.max].join(",") }),
    ...(r.crop && r.cropMode && { crop_mode: r.cropMode }),
    ...(r.seen && { seen_from: r.seen.from, seen_to: r.seen.to }),
  });
  const response = await call(`${voxels(key, entry)}/state${q}`, { signal });
  const header = (name: string) => response.headers.get(`x-rde-${name}`) ?? "0";
  return {
    full: await bytesOf(response),
    tNs: BigInt(header("t-ns")),
    session: Number(header("session")),
    sequence: Number(header("sequence")),
    resolution: Number(header("resolution")),
    lod: Number(header("lod")),
    voxels: Number(header("voxels")),
  };
}

/**
 * GET /sessions/{key}/voxels/{entry}/deltas: the changes with t0 < t <= t1. When `truncated`, the
 * rest is asked for from the time of the last record.
 */
export async function fetchVoxelDeltas(
  key: string,
  entry: string,
  r: { t0: bigint; t1: bigint; lod: number },
  signal?: AbortSignal,
): Promise<{ bytes: ArrayBuffer; truncated: boolean }> {
  const q = query({ t0: String(r.t0), t1: String(r.t1), lod: r.lod });
  const response = await call(`${voxels(key, entry)}/deltas${q}`, { signal });
  return {
    bytes: await bytesOf(response),
    truncated: response.headers.get("x-rde-truncated") === "true",
  };
}

/**
 * GET /sessions/{key}/voxels/{entry}/probe: the voxel of the recorded size at a point, in meters
 * of the renderer's Y-up world, at a time in ns.
 */
export function fetchVoxelProbe(
  key: string,
  entry: string,
  r: { t: bigint; point: readonly [number, number, number]; lod?: number },
  signal?: AbortSignal,
): Promise<VoxelProbe> {
  const [x, y, z] = r.point.map(String) as [string, string, string];
  // as texts: numbers are rounded
  const params: Record<string, string> = { t: String(r.t), x, y, z };
  if (r.lod !== undefined) params.lod = String(r.lod);
  const q = query(params);
  return json<VoxelProbe>(`${voxels(key, entry)}/probe${q}`, { signal });
}

/** The file name of a Content-Disposition header (filename* first, then filename). */
function fileNameOf(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      // bad encoding: fall through to filename
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  const name = (plain?.[1] ?? plain?.[2])?.trim();
  return name ? name : null;
}

/** POST /sessions/{key}/export: the file of a view's data and its name from the server. */
export async function exportView(
  key: string,
  req: QueryRequest,
  format: ExportFormat,
): Promise<{ blob: Blob; fileName: string }> {
  const body: ExportRequest = { request: req, format };
  const response = await call(`${session(key)}/export`, jsonInit("POST", body));
  const fileName = fileNameOf(response.headers.get("Content-Disposition")) ?? `export.${format}`;
  return { blob: await received(response.blob()), fileName };
}

const workspacePath = (key: string, name: string) =>
  `${session(key)}/workspaces/${encodeURIComponent(name)}`;

/** GET /sessions/{key}/workspaces/{name}; null when no workspace of this name is saved (204). */
export async function getWorkspace(key: string, name: string): Promise<Workspace | null> {
  const response = await call(workspacePath(key, name));
  return response.status === 204 ? null : jsonOf<Workspace>(response);
}

/** PUT /sessions/{key}/workspaces/{name}; returns the saved workspace. */
export function putWorkspace(key: string, name: string, ws: Workspace): Promise<Workspace> {
  return json<Workspace>(workspacePath(key, name), jsonInit("PUT", ws));
}

/** GET /templates: the workspace templates of the server. */
export function listTemplates(): Promise<Workspace[]> {
  return json<Workspace[]>("/templates");
}

/**
 * POST /sessions/{key}/templates/{id}/bind: the template with the topics of the session, and what
 * does not fit it. Nothing is saved.
 */
export function bindTemplate(sessionKey: string, templateId: string): Promise<BindResult> {
  const path = `${session(sessionKey)}/templates/${encodeURIComponent(templateId)}/bind`;
  return json<BindResult>(path, { method: "POST" });
}
