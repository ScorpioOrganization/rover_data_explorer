import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { arrowResponse, arrowTable, f64, i64 } from "../../test/arrow";
import { apiErrorResponse, mockFetch, type FetchCall } from "../../test/fetchMock";
import { formatTime } from "../../model/time";
import { voxelCtx } from "../../test/voxels";
import { withQueryClient } from "../../test/withQueryClient";
import { scene3dDefaults } from "../../views/scene3d/mark3d";
import type { Click } from "../host/SceneHost";
import type { WorkerRequest } from "../protocol";
import type { PickedVoxel, VoxelStatus } from "../voxels/messages";
import { Picking } from "./Tooltip";

const ctx = voxelCtx("vox");
const T0 = ctx.startNs;
const S = 1e9;
/** `s` seconds after the start, as the tooltip writes a time. */
const time = (s: number) => formatTime(T0 + s * 1e9, "since_start", T0, false);
const PROBE = "GET /api/v1/sessions/k/voxels/vox/probe";

/** Robot poses at (0, 0, 0), (1, 0, 0) and, later than the map, on the picked voxel. */
const track = () =>
  arrowResponse(
    arrowTable({
      t_ns: i64([T0, T0 + 2 * S, T0 + 20 * S]),
      x: f64([0, 1, 2.01]),
      y: f64([0, 0, -1.01]),
      z: f64([0, 0, 0.51]),
    }),
  );

/** World (2.01, 0.51, 1.01) is ROS (2.01, -1.01, 0.51). */
const HIT: PickedVoxel = {
  center: [2.01, 0.51, 1.01],
  resolution: 0.02,
  lod: 0,
  atNs: BigInt(T0) + 5_000_000_001n,
  mapNs: T0 + 5 * S,
  map: 1,
};

const probe = (more: object = {}) =>
  Response.json({ present: true, first_seen_ns: T0 + 3 * S, resolution: 0.02, ...more });

function setup(answer: (c: FetchCall) => Response = () => probe()) {
  const { calls } = mockFetch({
    "GET /api/v1/sessions/k/scene/pose": track,
    [PROBE]: answer,
  });
  const posted: WorkerRequest[] = [];
  const listeners = new Set<(payload: unknown) => void>();
  let click: (at: Click | null) => boolean = () => false;
  const scene = {
    status: "ready" as const,
    post: (r: WorkerRequest) => void posted.push(r),
    onModule: (_name: string, listener: (payload: unknown) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const onClick = (listener: typeof click) => {
    click = listener;
    return () => {};
  };
  const view = render(
    withQueryClient(
      <Picking spec={scene3dDefaults(ctx)} ctx={ctx} scene={scene} onClick={onClick} />,
    ),
  );
  const tell = (payload: unknown) => act(() => listeners.forEach((l) => l(payload)));
  const picks = () =>
    posted.flatMap((r) =>
      r.type === "module" ? [r.payload as { id: number; ndc: number[] }] : [],
    );
  return {
    calls,
    posted,
    tell,
    picks,
    view,
    click: (at: Partial<Click> | null = {}) => {
      let handled = false;
      act(() => {
        const surface = document.body;
        handled = click(at && { ndc: [0.5, -0.5], x: 30, y: 40, surface, ...at });
      });
      return handled;
    },
    /** The worker answers the last pick. */
    answer: (hit: PickedVoxel | null = HIT) =>
      tell({ type: "picked", id: picks().at(-1)?.id, hit }),
  };
}

const tooltip = () => screen.queryByTestId("scene3d-pick");
const shown = (tNs: number, map = HIT.map, isCurrent = true): VoxelStatus => ({
  state: "shown",
  map,
  tNs,
  lod: 0,
  crop: null,
  isPartial: false,
  isCurrent,
});

const initialTime = useTimeStore.getState();
const initialSession = useSessionStore.getState();
beforeEach(() => {
  useSessionStore.setState({ ...initialSession, key: "k", schema: ctx.schema, ctx }, true);
  useTimeStore.setState(initialTime, true);
  useTimeStore.getState().init({ t0_ns: T0, t1_ns: ctx.endNs }, null, T0 + 5 * S);
  useTimeStore.setState({ timeMode: "since_start" });
});

describe("tooltip", () => {
  it("is not moved by what the module says about compare mode", () => {
    const w = setup();
    w.tell({ type: "compare", problem: "too_large" });
    w.click();
    w.tell({ type: "compare", problem: null });
    w.answer();
    expect(tooltip()).not.toBeNull();
  });

  it("asks the worker about the clicked point", () => {
    const w = setup();
    w.click();
    expect(w.posted).toEqual([
      { type: "module", name: "voxels", payload: { type: "pick", id: 1, ndc: [0.5, -0.5] } },
    ]);
    expect(tooltip()).toBeNull();
  });

  it("shows position, first seen time and nearest pose sample", async () => {
    const w = setup();
    w.click();
    w.answer();
    expect(await screen.findByText(`First seen ${time(3)}`)).toBeInTheDocument();
    const text = tooltip()?.textContent;
    expect(text).toContain("x 2.01, y -1.01, z 0.51 m");
    expect(text).toContain("Voxel edge 0.02 m");
    // the sample on the voxel is later than the map
    expect(
      await screen.findByText(`Nearest robot pose at ${time(2)}, 1.52 m away`),
    ).toBeInTheDocument();
    expect(text).toContain(`Map of ${time(5)}`);
    const url = w.calls.find((c) => c.path.endsWith("/probe"));
    expect(Object.fromEntries(url?.query ?? [])).toEqual({
      t: String(HIT.atNs),
      x: "2.01",
      y: "0.51",
      z: "1.01",
      lod: "0",
    });
    expect(tooltip()).toHaveStyle({ left: "30px", top: "40px" });
  });

  it("shows only the position when probe fails", async () => {
    const w = setup(() => apiErrorResponse(409, "voxels_invalid"));
    w.click();
    w.answer();
    await screen.findByText(/x 2.01/);
    await vi.waitFor(() => expect(screen.queryByText(/loading/i)).toBeNull());
    expect(tooltip()?.textContent).not.toMatch(/First seen|Voxel edge|Nearest|Map of/);
  });

  it("asks the server about the voxel of the level that is drawn", async () => {
    const w = setup(() => probe({ resolution: 0.08 }));
    w.click();
    w.answer({ ...HIT, resolution: 0.08, lod: 1 });
    expect(await screen.findByText(`First seen ${time(3)}`)).toBeInTheDocument();
    expect(tooltip()?.textContent).toContain("Voxel edge 0.08 m");
    expect(w.calls.find((c) => c.path.endsWith("/probe"))?.query.get("lod")).toBe("1");
  });

  it("says when the first time is not known and when the map is the final one", async () => {
    const w = setup(() => probe({ present: false, first_seen_ns: null }));
    w.click();
    w.answer({ ...HIT, mapNs: null });
    expect(await screen.findByText("First seen: not known")).toBeInTheDocument();
    expect(tooltip()?.textContent).toContain("Map of the end of the session");
    // then every pose is one of the map
    expect(
      await screen.findByText(`Nearest robot pose at ${time(20)}, 0.00 m away`),
    ).toBeInTheDocument();
  });

  it("closes on a miss, the close button, a camera move and Escape", async () => {
    const w = setup();
    const open = async () => {
      w.click();
      w.answer();
      await screen.findByTestId("scene3d-pick");
    };
    await open();
    w.click();
    w.answer(null);
    expect(tooltip()).toBeNull();
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(tooltip()).toBeNull();
    await open();
    expect(w.click(null)).toBe(true);
    expect(tooltip()).toBeNull();
    expect(w.click(null)).toBe(false);
    await open();
    fireEvent.keyDown(screen.getByRole("button", { name: "Close" }), { key: "Escape" });
    expect(tooltip()).toBeNull();
  });

  it("ignores the answer to an older click and to a dismissed one", () => {
    const w = setup();
    w.click();
    w.click();
    w.tell({ type: "picked", id: 1, hit: HIT });
    expect(tooltip()).toBeNull();
    w.click(null);
    w.answer();
    expect(tooltip()).toBeNull();
  });

  const openOne = async (w: ReturnType<typeof setup>) => {
    w.click();
    w.answer();
    await screen.findByTestId("scene3d-pick");
  };

  it("goes with every other drawn map, also one of the same time", async () => {
    const w = setup();
    await openOne(w);
    w.tell(shown(HIT.mapNs!, HIT.map, false));
    expect(tooltip()).not.toBeNull();
    w.tell(shown(HIT.mapNs!, HIT.map + 1));
    expect(tooltip()).toBeNull();
    await openOne(w);
    w.tell({ state: "failed", code: "network", mapNs: HIT.mapNs, map: HIT.map });
    expect(tooltip()).not.toBeNull();
    w.tell({ state: "invalid", reason: "sequence_gap", t0Ns: T0, t1Ns: null });
    expect(tooltip()).toBeNull();
  });

  it("goes when the playing map moves on, and stays gone after a pause", async () => {
    const w = setup();
    await openOne(w);
    act(() => useTimeStore.setState({ playing: true }));
    w.tell(shown(T0 + 6 * S, HIT.map + 1));
    act(() => useTimeStore.setState({ playing: false }));
    expect(tooltip()).toBeNull();
  });

  it("gives the focus back to the scene when it is closed", async () => {
    const surface = document.body.appendChild(document.createElement("div"));
    surface.tabIndex = 0;
    const w = setup();
    const close = () => screen.getByRole("button", { name: "Close" });
    for (const by of [
      () => fireEvent.click(close()),
      () => fireEvent.keyDown(close(), { key: "Escape" }),
    ]) {
      w.click({ surface });
      w.answer();
      await screen.findByTestId("scene3d-pick");
      close().focus();
      by();
      expect(document.activeElement).toBe(surface);
    }
    surface.remove();
  });
});
