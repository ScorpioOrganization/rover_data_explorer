import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { createQueryClient } from "../../data/queryClient";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { VoxelInfo } from "../../model/generated/VoxelInfo";
import { arrowResponse, arrowTable, f64, i64 } from "../../test/arrow";
import { apiErrorResponse, mockFetch, type FetchCall } from "../../test/fetchMock";
import { voxelCtx } from "../../test/voxels";
import { scene3dDefaults } from "../../views/scene3d/mark3d";
import { SCENE3D_SETTINGS } from "../config";
import type { ErrorCode, WorkerRequest } from "../protocol";
import type { VoxelCompare, VoxelRequest, VoxelShow, VoxelStatus } from "./messages";
import { VoxelLayers } from "./VoxelLayers";

const ctx = voxelCtx("vox");
const T0 = ctx.startNs;
const S = 1e9;
const INFO: VoxelInfo = {
  levels: [0.02],
  voxels_per_level: [10],
  extent: { min: [0, 0, 0], max: [2, 4, 6] },
  segments: [],
  validity: [],
};
const VOXELS = "/api/v1/sessions/k/voxels/vox";
const POSE = "GET /api/v1/sessions/k/scene/pose";

const track = () =>
  arrowResponse(
    arrowTable({ t_ns: i64([T0, T0 + 10 * S]), x: f64([1, 5]), y: f64([2, 6]), z: f64([0, 0]) }),
  );

function setup(
  routes: Record<string, (c: FetchCall) => Response> = {},
  style: Record<string, unknown> = {},
) {
  const { calls } = mockFetch({
    [`GET ${VOXELS}/info`]: () => Response.json(INFO),
    [POSE]: track,
    ...routes,
  });
  const posted: WorkerRequest[] = [];
  const listeners = new Set<(payload: unknown) => void>();
  const clearError = vi.fn<(code: ErrorCode) => void>();
  const post = (r: WorkerRequest) => void posted.push(r);
  const onModule = (_name: string, listener: (payload: unknown) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const defaults = scene3dDefaults(ctx);
  const spec: ViewSpec = {
    ...defaults,
    style: { ...(defaults.style as Record<string, unknown>), ...style } as ViewSpec["style"],
  };
  const node = (s: ViewSpec, status: "loading" | "ready" = "ready") => (
    <VoxelLayers spec={s} ctx={ctx} scene={{ status, post, onModule, clearError }} />
  );
  const client = createQueryClient();
  const inClient = (child: ReactNode) => (
    <QueryClientProvider client={client}>{child}</QueryClientProvider>
  );
  const view = render(inClient(node(spec, "loading")));
  const requests = () =>
    // the colouring has its own message (coloring.test.tsx)
    posted
      .filter((r) => r.type !== "coloring")
      .map((r) => {
        if (r.type !== "module" || r.name !== "voxels") throw new Error(`odd message ${r.type}`);
        return r.payload as VoxelRequest;
      });
  return {
    calls,
    client,
    clearError,
    spec,
    requests,
    shows: () => requests().filter((r): r is VoxelShow => r.type === "show"),
    ready: () => view.rerender(inClient(node(spec))),
    tell: (s: VoxelStatus | VoxelCompare) => act(() => listeners.forEach((l) => l(s))),
    unmount: view.unmount,
  };
}

/** Lets the mocked requests answer without moving the fake clock. */
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

const initialTime = useTimeStore.getState();
const initialSession = useSessionStore.getState();
beforeEach(() => {
  vi.useFakeTimers();
  useSessionStore.setState({ ...initialSession, key: "k", schema: ctx.schema, ctx }, true);
  useTimeStore.setState(initialTime, true);
  useTimeStore.getState().init({ t0_ns: T0, t1_ns: ctx.endNs }, null, T0 + 3 * S);
});
afterEach(() => vi.useRealTimers());

async function started(...args: Parameters<typeof setup>) {
  const w = setup(...args);
  await settle();
  w.ready();
  await settle();
  return w;
}

describe("voxel layers of the page", () => {
  it("asks to compare with the final map, and says why it cannot", async () => {
    const w = await started({}, { compareFinal: true });
    expect(w.shows().at(-1)).toMatchObject({ compareFinal: true });
    const off = /Compare mode is off/;
    expect(screen.queryByText(off)).toBeNull();
    w.tell({ type: "compare", problem: "too_large" });
    expect(screen.getByText(off).textContent).toContain("does not fit");
    w.tell({ type: "compare", problem: "invalid" });
    expect(screen.getByText(off).textContent).toContain("incomplete");
    w.tell({ type: "compare", problem: "internal" });
    expect(screen.getByText(off).textContent).toContain("Turn the comparison off and on");
    w.tell({ type: "compare", problem: null });
    expect(screen.queryByText(off)).toBeNull();
  });

  it("sends the source and the map of the playhead once the worker is ready", async () => {
    const w = setup();
    await settle();
    expect(w.requests()).toEqual([]);
    w.ready();
    await settle();
    expect(w.requests()).toEqual([
      { type: "source", sessionKey: "k", entry: "vox", info: INFO },
      {
        type: "show",
        tNs: T0 + 3 * S,
        playing: false,
        colorMode: "height",
        // the last pose at the playhead, in the renderer's world
        center: [1, 0, -2],
        cropEdgeM: 12,
        detail: "downsampled",
        compareFinal: false,
      },
    ]);
  });

  it("sends the source again after a re-ingest, also when the map info is the same", async () => {
    // what is cached for good is loaded again when the ingest of the session finishes
    const w = await started();
    const sources = () => w.requests().filter((r) => r.type === "source");
    expect(sources()).toHaveLength(1);
    await act(() => w.client.invalidateQueries({ queryKey: ["voxel-info", "k"] }));
    await settle();
    expect(w.calls.filter((c) => c.path === `${VOXELS}/info`)).toHaveLength(2);
    expect(sources()).toEqual(Array(2).fill(sources()[0]));
    // followed by the map to draw
    expect(w.requests().at(-1)).toMatchObject({ type: "show", tNs: T0 + 3 * S });
  });

  it("asks for the poses of the whole session, the last record included", async () => {
    const w = await started();
    const [pose] = w.calls.filter((c) => c.path.endsWith("/scene/pose"));
    expect(pose?.query.get("entry")).toBe("robot_pose");
    expect(Number(pose?.query.get("t0"))).toBe(T0);
    expect(Number(pose?.query.get("t1"))).toBeGreaterThan(ctx.endNs);
  });

  it("centres the box on the map when there are no poses", async () => {
    const w = await started({ [POSE]: () => apiErrorResponse(400, "invalid_request") });
    expect(w.shows().at(-1)?.center).toEqual([1, 2, 3]);
  });

  it("waits until the playhead rests before it asks for the map of a new time", async () => {
    const w = await started();
    const before = w.shows().length;
    for (const s of [11, 12, 13]) {
      act(() => useTimeStore.getState().setPlayhead(T0 + s * S));
      await pass(SCENE3D_SETTINGS.scrubDebounceMs - 1);
    }
    expect(w.shows()).toHaveLength(before);
    await pass(1);
    expect(w.shows()).toHaveLength(before + 1);
    expect(w.shows().at(-1)).toMatchObject({
      tNs: T0 + 13 * S,
      playing: false,
      center: [5, 0, -6],
    });
  });

  it("follows the playhead in steps while playing", async () => {
    const w = await started();
    const before = w.shows().length;
    act(() => useTimeStore.getState().play());
    for (let i = 1; i <= 60; i++) {
      act(() => useTimeStore.getState().setPlayhead(T0 + 3 * S + i * 1e7));
      await pass(1000 / 60);
    }
    const steps = w.shows().slice(before);
    expect(steps.length).toBeGreaterThanOrEqual(3);
    expect(steps.length).toBeLessThanOrEqual(1000 / SCENE3D_SETTINGS.playbackStepMs + 1);
    expect(steps.every((s) => s.playing)).toBe(true);
    act(() => useTimeStore.getState().pause());
    await pass(SCENE3D_SETTINGS.scrubDebounceMs);
    expect(w.shows().at(-1)).toMatchObject({ playing: false, tNs: T0 + 3 * S + 60 * 1e7 });
  });

  it("asks for the final map with mapTime final, and without a playhead", async () => {
    const w = await started({}, { mapTime: "final", colorMode: "time", cropEdgeM: 5 });
    expect(w.shows().at(-1)).toMatchObject({ tNs: null, colorMode: "time", cropEdgeM: 5 });
    w.unmount();
    useTimeStore.getState().init({ t0_ns: T0, t1_ns: ctx.endNs });
    const v = await started();
    // the box is around the last pose then
    expect(v.shows().at(-1)).toMatchObject({ tNs: null, center: [5, 0, -6] });
  });

  it("falls back to the defaults for a style that makes no sense", async () => {
    const w = await started({}, { colorMode: "odd", cropEdgeM: -3 });
    expect(w.shows().at(-1)).toMatchObject({ colorMode: "height", cropEdgeM: 12 });
  });

  it("hides the voxels when the layers go away", async () => {
    const w = await started();
    w.unmount();
    expect(w.requests().at(-1)).toEqual({ type: "hide" });
    const sent = w.requests().length;
    useTimeStore.getState().setPlayhead(T0 + 20 * S);
    vi.advanceTimersByTime(1000);
    expect(w.requests()).toHaveLength(sent);
  });
});

describe("voxel notes", () => {
  const shown: VoxelStatus = {
    state: "shown",
    map: 1,
    tNs: T0,
    lod: 0,
    crop: null,
    isPartial: false,
    isCurrent: true,
  };

  it("says while the map loads, and nothing once it is shown", async () => {
    const w = await started();
    w.tell({ state: "loading" });
    expect(screen.getByRole("status")).toHaveTextContent("Loading the voxel map");
    w.tell(shown);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByTestId("scene3d-voxels")).toHaveAttribute("data-state", "shown");
  });

  it("has clear texts for a map that is too large and for an entry without a voxel cache", async () => {
    const w = await started();
    w.tell({ state: "failed", code: "no_level", mapNs: null });
    expect(screen.getByRole("status")).toHaveTextContent("another resolution");
    w.tell({ state: "failed", code: "too_large", mapNs: null });
    expect(screen.getByRole("status")).toHaveTextContent("too large");
    w.tell({ state: "failed", code: "network", mapNs: null });
    expect(screen.getByRole("status")).toHaveTextContent("The server does not answer");
    w.unmount();
    await started({ [`GET ${VOXELS}/info`]: () => apiErrorResponse(400, "unsupported") });
    expect(screen.getByRole("status")).toHaveTextContent("voxel map of this session was not built");
  });

  it("says of what time the picture is when the asked map takes a while", async () => {
    const w = await started();
    const old: VoxelStatus = { ...shown, tNs: T0 + 5 * S, isCurrent: false };
    w.tell(old);
    await pass(SCENE3D_SETTINGS.staleNoteDelayMs - 1);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByTestId("scene3d-voxels")).toHaveAttribute("data-current", "false");
    // a map in time starts the wait again
    w.tell(shown);
    w.tell(old);
    await pass(SCENE3D_SETTINGS.staleNoteDelayMs - 1);
    expect(screen.queryByRole("status")).toBeNull();
    await pass(1);
    expect(screen.getByRole("status")).toHaveTextContent(
      /Loading the voxel map of the playhead\. The picture shows the map of .*:25\./,
    );
    w.tell({ ...old, tNs: null });
    expect(screen.getByRole("status")).toHaveTextContent("map of the end of the session");
    w.tell(shown);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says of what time the picture is after the changes failed to load", async () => {
    const w = await started();
    w.tell({ state: "failed", code: "network", mapNs: T0 + 5 * S });
    expect(screen.getByRole("status")).toHaveTextContent(
      /The server does not answer.*The picture shows the map of .*:25\./,
    );
  });

  it("takes the size error back once a whole map is shown", async () => {
    const w = await started();
    w.tell({ ...shown, isPartial: true });
    expect(w.clearError).not.toHaveBeenCalled();
    w.tell(shown);
    expect(w.clearError).toHaveBeenCalledWith("layer_too_large");
  });
});
