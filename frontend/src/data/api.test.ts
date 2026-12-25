import { describe, expect, it } from "vitest";
import type { QueryRequest } from "../model/generated/QueryRequest";
import type { VoxelInfo } from "../model/generated/VoxelInfo";
import type { Workspace } from "../model/generated/Workspace";
import { emptyViewSpec } from "../model/viewSpec";
import { arrowResponse, arrowTable, f64, i64, utf8 } from "../test/arrow";
import { apiErrorResponse, brokenBody, mockFetch } from "../test/fetchMock";
import { S0, at } from "../test/fixtures/schema";
import {
  ApiError,
  evaluateConditions,
  exportView,
  fetchSceneJoints,
  fetchSceneOverlays,
  fetchScenePose,
  fetchVoxelDeltas,
  fetchVoxelInfo,
  fetchVoxelProbe,
  fetchVoxelState,
  getAvailability,
  getHealth,
  getRecord,
  getRecords,
  getSchema,
  getTimelineEvents,
  getWorkspace,
  listSessions,
  listTemplates,
  putWorkspace,
  queryView,
  removeFromCache,
  startIngest,
} from "./api";

const KEY = "s1-0123456789ab";
const base = `/api/v1/sessions/${KEY}`;
const window = { t0_ns: S0, t1_ns: at(600) };

function request(): QueryRequest {
  return { view: emptyViewSpec(), window, pixel_width: 800, conditions: [] };
}

function workspace(): Workspace {
  return {
    workspace_version: 1,
    name: "default",
    session_key: KEY,
    layout: null,
    views: [],
    conditions: [],
    window,
    playhead_ns: null,
    revision: 0,
  };
}

describe("api", () => {
  it("decodes Arrow IPC responses with tableFromIPC", async () => {
    const table = arrowTable(
      { series: utf8(["a.x", "a.x"]), t_ns: i64([S0, at(1)]), v: f64([1.5, null]) },
      { "rde.kind": "timeseries" },
    );
    const { calls } = mockFetch({ [`POST ${base}/query`]: () => arrowResponse(table) });
    const req = request();
    const got = await queryView(KEY, req);
    expect(got.numRows).toBe(2);
    expect(got.getChild("series")?.get(0)).toBe("a.x");
    expect(got.getChild("v")?.get(0)).toBe(1.5);
    expect(got.schema.metadata.get("rde.kind")).toBe("timeseries");
    expect(calls[0]?.body).toEqual(req);
  });

  it("turns JSON error bodies into ApiError with code", async () => {
    mockFetch({ [`POST ${base}/query`]: () => apiErrorResponse(400, "unknown_field") });
    const err = await queryView(KEY, request()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(400);
    expect((err as ApiError).code).toBe("unknown_field");
  });

  it("keeps the details of an error body", async () => {
    mockFetch({
      [`PUT ${base}/workspaces/default`]: () =>
        Response.json(
          { error: { code: "workspace_conflict", message: "m", details: { revision: 3 } } },
          { status: 409 },
        ),
    });
    const err = await putWorkspace(KEY, "default", workspace()).catch((e: unknown) => e);
    expect((err as ApiError).code).toBe("workspace_conflict");
    expect((err as ApiError).details).toEqual({ revision: 3 });
    mockFetch({ [`POST ${base}/query`]: () => apiErrorResponse(400, "unknown_field") });
    const plain = await queryView(KEY, request()).catch((e: unknown) => e);
    expect((plain as ApiError).details).toBeUndefined();
  });

  it("gives code unknown for an error without a JSON body", async () => {
    mockFetch({ [`GET ${base}/schema`]: () => new Response("<html>", { status: 502 }) });
    const err = await getSchema(KEY).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(502);
    expect((err as ApiError).code).toBe("unknown");
  });

  it("turns a network failure into ApiError network", async () => {
    mockFetch({ [`GET /api/v1/sessions`]: () => Promise.reject(new TypeError("down")) });
    const err = await listSessions().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("network");
    expect((err as ApiError).status).toBe(0);
  });

  it("passes an abort through unchanged", async () => {
    const controller = new AbortController();
    mockFetch({
      [`POST ${base}/query`]: ({ signal }) =>
        new Promise((_, reject) =>
          signal?.addEventListener("abort", () => reject(signal.reason as Error)),
        ),
    });
    const pending = queryView(KEY, request(), controller.signal).catch((e: unknown) => e);
    controller.abort();
    const err = await pending;
    expect(err).not.toBeInstanceOf(ApiError);
    expect((err as Error).name).toBe("AbortError");
  });

  it("turns a connection lost while the body is read into ApiError network", async () => {
    const lost = () => brokenBody(new TypeError("network error"));
    mockFetch({
      "GET /api/v1/sessions": lost,
      [`POST ${base}/query`]: lost,
      [`GET ${base}/voxels/v/state`]: lost,
      [`GET ${base}/voxels/v/deltas`]: lost,
      [`POST ${base}/export`]: lost,
      [`GET ${base}/workspaces/default`]: lost,
    });
    for (const request_ of [
      () => listSessions(),
      () => queryView(KEY, request()),
      () => fetchVoxelState(KEY, "v", { t: 1n, lod: 0 }),
      () => fetchVoxelDeltas(KEY, "v", { t0: 0n, t1: 1n, lod: 0 }),
      () => exportView(KEY, request(), "csv"),
      () => getWorkspace(KEY, "default"),
    ]) {
      const err = await request_().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ status: 0, code: "network" });
    }
  });

  it("passes an abort while the body is read through unchanged", async () => {
    const aborted = new DOMException("stopped", "AbortError");
    mockFetch({
      [`GET ${base}/voxels/v/state`]: () => brokenBody(aborted),
      [`GET ${base}/voxels/v/info`]: () => brokenBody(aborted, 500),
    });
    for (const pending of [
      fetchVoxelState(KEY, "v", { t: 1n, lod: 0 }),
      fetchVoxelInfo(KEY, "v"),
    ]) {
      const err = await pending.catch((e: unknown) => e);
      expect(err).not.toBeInstanceOf(ApiError);
      expect((err as Error).name).toBe("AbortError");
    }
  });

  it("getWorkspace reads 204 as no saved workspace", async () => {
    mockFetch({
      [`GET ${base}/workspaces/default`]: () => new Response(null, { status: 204 }),
    });
    expect(await getWorkspace(KEY, "default")).toBeNull();
  });

  it("getWorkspace keeps a 404 as an error, whatever its code", async () => {
    mockFetch({
      [`GET ${base}/workspaces/default`]: () => apiErrorResponse(404, "workspace_not_found"),
    });
    await expect(getWorkspace(KEY, "default")).rejects.toMatchObject({ status: 404 });
  });

  it("getWorkspace keeps a 404 session_not_found as an error", async () => {
    mockFetch({
      [`GET ${base}/workspaces/default`]: () => apiErrorResponse(404, "session_not_found"),
    });
    await expect(getWorkspace(KEY, "default")).rejects.toMatchObject({
      code: "session_not_found",
    });
  });

  it("putWorkspace sends the workspace and returns the answer", async () => {
    const ws = workspace();
    const { calls } = mockFetch({
      [`PUT ${base}/workspaces/default`]: (c) => Response.json(c.body),
      [`GET ${base}/workspaces/default`]: () => Response.json(ws),
    });
    expect(await putWorkspace(KEY, "default", ws)).toEqual(ws);
    expect(calls[0]?.body).toEqual(ws);
    expect(await getWorkspace(KEY, "default")).toEqual(ws);
  });

  it("exportView reads the file name from Content-Disposition", async () => {
    const { calls } = mockFetch({
      [`POST ${base}/export`]: () =>
        new Response("a,b\n1,2\n", {
          headers: {
            "Content-Type": "text/csv",
            "Content-Disposition": 'attachment; filename="drive_2026-11-29_vesc.csv"',
          },
        }),
    });
    const req = request();
    const { blob, fileName } = await exportView(KEY, req, "csv");
    expect(fileName).toBe("drive_2026-11-29_vesc.csv");
    expect(await blob.text()).toBe("a,b\n1,2\n");
    expect(calls[0]?.body).toEqual({ request: req, format: "csv" });
  });

  it("exportView falls back to a name from the format", async () => {
    mockFetch({ [`POST ${base}/export`]: () => new Response("{}") });
    expect((await exportView(KEY, request(), "json")).fileName).toBe("export.json");
  });

  it("getAvailability joins entries with commas", async () => {
    const table = arrowTable({ entry: utf8(["a"]), covered: f64([1]) });
    const { calls } = mockFetch({ [`GET ${base}/availability`]: () => arrowResponse(table) });
    await getAvailability(KEY, ["vesc1_current", "robot_pose"], window, 10);
    const q = calls[0]!.query;
    expect(q.get("entries")).toBe("vesc1_current,robot_pose");
    expect(calls[0]!.url).toContain("entries=vesc1_current,robot_pose");
    expect(q.get("t0")).toBe(String(S0));
    expect(q.get("t1")).toBe("1700000600000000000");
    expect(q.get("bins")).toBe("10");
  });

  it("sends the query parameters of records, record and timeline events", async () => {
    const empty = arrowTable({ t_ns: i64([]) });
    const tree = { entry: "robot_pose", row: 3, t_ns: S0, stamp_ns: null, format: "v3", value: {} };
    const { calls } = mockFetch({
      [`GET ${base}/records`]: () => arrowResponse(empty),
      [`GET ${base}/record`]: () => Response.json(tree),
      [`GET ${base}/timeline-events`]: () => arrowResponse(empty),
    });
    await getRecords(KEY, { entry: "robot_pose", t0: S0, t1: at(10), limit: 100, offset: 200 });
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      entry: "robot_pose",
      t0: String(S0),
      t1: "1700000010000000000",
      limit: "100",
      offset: "200",
    });
    expect(await getRecord(KEY, "robot_pose", 3)).toEqual(tree);
    expect(Object.fromEntries(calls[1]!.query)).toEqual({ entry: "robot_pose", row: "3" });
    await getTimelineEvents(KEY, window);
    expect(Object.fromEntries(calls[2]!.query)).toEqual({
      t0: String(S0),
      t1: "1700000600000000000",
    });
  });

  it("uses the methods and paths of the session endpoints", async () => {
    const { calls } = mockFetch({
      "GET /api/v1/health": () =>
        Response.json({ status: "ok", version: "0.2.0", data_dir: "/data" }),
      "GET /api/v1/sessions": () => Response.json([]),
      "GET /api/v1/templates": () => Response.json([]),
      [`POST ${base}/ingest`]: () => new Response(null, { status: 202 }),
      [`DELETE ${base}/cache`]: () => new Response(null, { status: 204 }),
      [`POST ${base}/conditions`]: () => Response.json([{ id: "@keep", intervals: [] }]),
    });
    expect(await getHealth()).toEqual({ status: "ok", version: "0.2.0", data_dir: "/data" });
    expect(await listSessions()).toEqual([]);
    expect(await listTemplates()).toEqual([]);
    await startIngest(KEY);
    await removeFromCache(KEY);
    const conds = { conditions: [], window };
    expect(await evaluateConditions(KEY, conds)).toEqual([{ id: "@keep", intervals: [] }]);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /api/v1/health",
      "GET /api/v1/sessions",
      "GET /api/v1/templates",
      `POST ${base}/ingest`,
      `DELETE ${base}/cache`,
      `POST ${base}/conditions`,
    ]);
    expect(calls[5]?.body).toEqual(conds);
  });

  it("fetchScenePose sends the window, the limit and the color field", async () => {
    const table = arrowTable({ t_ns: i64([S0]), x: f64([1]) }, {});
    const { calls } = mockFetch({ [`GET ${base}/scene/pose`]: () => arrowResponse(table) });
    const p = { entry: "robot_pose", window, maxPoints: 500 };
    expect((await fetchScenePose(KEY, p)).numRows).toBe(1);
    await fetchScenePose(KEY, { ...p, color: "a.b c" });
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      entry: "robot_pose",
      t0: String(window.t0_ns),
      t1: String(window.t1_ns),
      max_points: "500",
    });
    expect(calls[1]?.query.get("color")).toBe("a.b c");
  });

  it("fetchSceneJoints returns the joints, or null before the first message", async () => {
    const joints = { t_ns: S0, positions: { shoulder: 0.5 } };
    const { calls } = mockFetch({
      [`GET ${base}/scene/joints`]: (c) =>
        Response.json(c.query.get("entry") === "joint_states" ? joints : null),
    });
    expect(await fetchSceneJoints(KEY, "joint_states", at(3))).toEqual(joints);
    expect(await fetchSceneJoints(KEY, "other", at(3))).toBeNull();
    expect(calls[0]?.query.get("t")).toBe(String(at(3)));
  });

  it("fetchSceneOverlays asks for the goals and paths at a time", async () => {
    const overlays = { goals: [], paths: [] };
    const { calls } = mockFetch({
      [`GET ${base}/scene/overlays`]: () => Response.json(overlays),
    });
    expect(await fetchSceneOverlays(KEY, at(3), "robot_pose")).toEqual(overlays);
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      t: String(at(3)),
      pose_entry: "robot_pose",
    });
  });

  it("fetchVoxelInfo asks for the levels of the entry", async () => {
    const info = { levels: [0.02], voxels_per_level: [7], segments: [], validity: [] };
    mockFetch({ [`GET ${base}/voxels/a%20b/info`]: () => Response.json(info) });
    expect(await fetchVoxelInfo(KEY, "a b")).toEqual(info);
  });

  it("fetchVoxelProbe asks about one point, the time to the ns", async () => {
    const probe = { present: true, first_seen_ns: S0, resolution: 0.02 };
    const { calls } = mockFetch({
      [`GET ${base}/voxels/a%20b/probe`]: () => Response.json(probe),
    });
    const at = { t: 1764410400123456789n, point: [1.01, -0.5, 1e-7] as const };
    expect(await fetchVoxelProbe(KEY, "a b", at)).toEqual(probe);
    expect(calls[0]?.url).toBe(
      `${base}/voxels/a%20b/probe?t=1764410400123456789&x=1.01&y=-0.5&z=1e-7`,
    );
  });

  it("fetchVoxelState returns the bytes and the headers, the time to the ns", async () => {
    const { calls } = mockFetch({
      [`GET ${base}/voxels/vox/state`]: () =>
        new Response(new Uint8Array([1, 2, 3]), {
          headers: {
            "x-rde-t-ns": "1764410400123456789",
            "x-rde-session": "2345678901234567",
            "x-rde-sequence": "12",
            "x-rde-resolution": "0.08",
            "x-rde-lod": "1",
            "x-rde-voxels": "42",
          },
        }),
    });
    const state = await fetchVoxelState(KEY, "vox", { t: 1764410400123456789n, lod: 1 });
    expect(new Uint8Array(state.full)).toEqual(new Uint8Array([1, 2, 3]));
    expect(state).toMatchObject({
      tNs: 1764410400123456789n,
      session: 2345678901234567,
      sequence: 12,
      resolution: 0.08,
      lod: 1,
      voxels: 42,
    });
    expect(calls[0]?.url).toBe(`${base}/voxels/vox/state?t=1764410400123456789&lod=1`);
  });

  it("fetchVoxelState sends the crop box unrounded and the first seen range", async () => {
    const { calls } = mockFetch({
      [`GET ${base}/voxels/vox/state`]: () => new Response(new Uint8Array()),
    });
    const crop: VoxelInfo["extent"] = { min: [-0.5, 0, 1.25], max: [0.5, 1, 2.25] };
    await fetchVoxelState(KEY, "vox", { t: "final", lod: 0, crop, cropMode: "outside" });
    await fetchVoxelState(KEY, "vox", { t: 5n, lod: 2, seen: { from: 10, to: 20 } });
    expect(Object.fromEntries(calls[0]!.query)).toEqual({
      t: "final",
      lod: "0",
      crop: "-0.5,0,1.25,0.5,1,2.25",
      crop_mode: "outside",
    });
    expect(Object.fromEntries(calls[1]!.query)).toEqual({
      t: "5",
      lod: "2",
      seen_from: "10",
      seen_to: "20",
    });
  });

  it("fetchVoxelDeltas says when the answer was cut", async () => {
    const { calls } = mockFetch({
      [`GET ${base}/voxels/vox/deltas`]: (c) =>
        new Response(new Uint8Array([9]), {
          headers: c.query.get("t0") === "1" ? { "x-rde-truncated": "true" } : {},
        }),
    });
    const cut = await fetchVoxelDeltas(KEY, "vox", { t0: 1n, t1: 9n, lod: 1 });
    expect(new Uint8Array(cut.bytes)).toEqual(new Uint8Array([9]));
    expect(cut.truncated).toBe(true);
    expect((await fetchVoxelDeltas(KEY, "vox", { t0: 2n, t1: 9n, lod: 1 })).truncated).toBe(false);
    expect(calls[0]?.url).toBe(`${base}/voxels/vox/deltas?t0=1&t1=9&lod=1`);
  });

  it("encodes the session key in the path", async () => {
    const { calls } = mockFetch({});
    await getSchema("a b/c").catch(() => undefined);
    expect(calls[0]?.url).toBe("/api/v1/sessions/a%20b%2Fc/schema");
  });
});
