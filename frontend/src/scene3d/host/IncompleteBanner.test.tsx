import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { VoxelInfo } from "../../model/generated/VoxelInfo";
import { arrowResponse, arrowTable, f64, i64, utf8 } from "../../test/arrow";
import { apiErrorResponse, mockFetch } from "../../test/fetchMock";
import { voxelCtx } from "../../test/voxels";
import { withQueryClient } from "../../test/withQueryClient";
import { scene3dDefaults } from "../../views/scene3d/mark3d";
import type { VoxelStatus } from "../voxels/messages";
import { VoxelLayers } from "../voxels/VoxelLayers";

const ctx = voxelCtx("vox");
const T0 = ctx.startNs;
const S = 1e9;
const at = (s: number) => T0 + s * S;
const INFO: VoxelInfo = {
  levels: [0.02],
  voxels_per_level: [10],
  extent: { min: [0, 0, 0], max: [2, 4, 6] },
  segments: [],
  validity: [],
};

type Span = [from: number, to: number, label: string];
const SPANS: Span[] = [
  [2, 10, "valid"],
  [10, 20, "sequence_gap"],
  [20, 30, "valid"],
];

const listeners = new Set<(payload: unknown) => void>();
const tell = (s: VoxelStatus) => act(() => listeners.forEach((l) => l(s)));
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const banner = () => screen.queryByTestId("scene3d-incomplete");
const seek = (s: number) => act(() => useTimeStore.getState().setPlayhead(at(s)));

async function setup(spans: Span[] = SPANS, style: Record<string, unknown> = {}) {
  mockFetch({
    "GET /api/v1/sessions/k/voxels/vox/info": () => Response.json(INFO),
    "GET /api/v1/sessions/k/scene/pose": () => apiErrorResponse(400, "invalid_request"),
    "GET /api/v1/sessions/k/timeline-events": () =>
      arrowResponse(
        arrowTable({
          lane: utf8(spans.map(() => "voxel_validity:vox")),
          t0_ns: i64(spans.map((s) => at(s[0]))),
          t1_ns: i64(spans.map((s) => at(s[1]))),
          label: utf8(spans.map((s) => s[2])),
          value: f64(spans.map((s) => Number(s[2] === "valid"))),
        }),
      ),
  });
  const defaults = scene3dDefaults(ctx);
  const spec: ViewSpec = {
    ...defaults,
    style: { ...(defaults.style as Record<string, unknown>), ...style } as ViewSpec["style"],
  };
  const scene = {
    status: "ready" as const,
    post: () => {},
    onModule: (_name: string, listener: (payload: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clearError: () => {},
  };
  render(
    withQueryClient(
      <div className="rde-scene3d">
        <div className="rde-scene3d-surface" tabIndex={0} />
        <VoxelLayers spec={spec} ctx={ctx} scene={scene} />
      </div>,
    ),
  );
  await settle();
  await settle();
}

const initialTime = useTimeStore.getState();
const initialSession = useSessionStore.getState();
beforeEach(() => {
  vi.useFakeTimers();
  listeners.clear();
  useSessionStore.setState({ ...initialSession, key: "k", schema: ctx.schema, ctx }, true);
  useTimeStore.setState(initialTime, true);
  useTimeStore.getState().init({ t0_ns: T0, t1_ns: ctx.endNs }, null, at(5));
});
afterEach(() => vi.useRealTimers());

const shown: VoxelStatus = {
  state: "shown",
  map: 1,
  tNs: at(5),
  lod: 0,
  crop: null,
  isPartial: false,
  isCurrent: true,
};

describe("scene incomplete handling", () => {
  it("shows the banner with the reason in a gap of the lane, and takes it away after it", async () => {
    await setup();
    expect(banner()).toBeNull();
    seek(15);
    expect(banner()).toHaveTextContent("Voxel map incomplete here");
    expect(banner()).toHaveTextContent("messages of the voxel map are missing");
    seek(25);
    expect(banner()).toBeNull();
  });

  it("knows the time before the first and after the last voxel message", async () => {
    await setup();
    seek(1);
    expect(banner()).toHaveTextContent("has not sent the whole map yet");
    seek(31);
    expect(banner()).toHaveTextContent("after the last voxel message");
  });

  it("shows the banner instead of an error toast on 409 voxels_invalid", async () => {
    await setup([]);
    tell({ state: "invalid", reason: "decode_error", t0Ns: at(4), t1Ns: at(6) });
    expect(banner()).toHaveTextContent("Voxel map incomplete here");
    expect(banner()).toHaveTextContent("could not be read");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByRole("status")).toEqual([banner()]);
  });

  it("says that the map got too large to be stored", async () => {
    await setup([]);
    tell({ state: "invalid", reason: "map_too_large", t0Ns: at(4), t1Ns: at(6) });
    expect(banner()).toHaveTextContent("the voxel map got too large to be stored");
  });

  it("forgets the 409 of a stretch the playhead left", async () => {
    await setup();
    seek(15);
    tell({ state: "invalid", reason: "sequence_gap", t0Ns: at(10), t1Ns: at(20) });
    seek(25);
    // the worker still says it until the map of the new time is here
    expect(banner()).toBeNull();
  });

  it("says nothing else about the map while the banner is shown", async () => {
    await setup();
    seek(15);
    tell({ ...shown, isCurrent: false });
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(screen.getAllByRole("status")).toEqual([banner()]);
  });

  it("the jump button moves the playhead to the nearest valid time", async () => {
    await setup();
    seek(12);
    fireEvent.click(screen.getByRole("button", { name: "Go to the nearest time with a map" }));
    expect(useTimeStore.getState().playheadNs).toBeLessThan(at(10));
    expect(useTimeStore.getState().playheadNs).toBeGreaterThan(at(9.999));
    expect(banner()).toBeNull();
    seek(18);
    fireEvent.click(screen.getByRole("button", { name: "Go to the nearest time with a map" }));
    expect(useTimeStore.getState().playheadNs).toBeGreaterThan(at(20));
    expect(banner()).toBeNull();
  });

  it("shows the banner with the no valid history text when the whole session is invalid", async () => {
    await setup([[2, 30, "no_initial_full"]]);
    expect(banner()).toHaveTextContent("This session has no time with a complete voxel map.");
    expect(screen.queryByRole("button")).toBeNull();
    // also for the final map, which has no playhead
    act(() => useTimeStore.getState().init({ t0_ns: T0, t1_ns: ctx.endNs }));
    expect(banner()).not.toBeNull();
  });

  // the server's stretch [t, t + 1) is empty as numbers
  it("shows the banner for a 409 stretch as short as the step of a number", async () => {
    await setup([]);
    tell({ state: "invalid", reason: "no_data", t0Ns: at(5), t1Ns: at(5) });
    expect(banner()).toHaveTextContent("after the last voxel message");
    tell({ state: "invalid", reason: "no_data", t0Ns: at(4), t1Ns: at(5) });
    expect(banner()).not.toBeNull();
  });

  it("says title and reason as one translated sentence", async () => {
    await setup();
    seek(15);
    expect(banner()?.textContent).toContain(
      "Voxel map incomplete here: messages of the voxel map are missing",
    );
  });

  it("gives the focus to the scene when the jump button goes away", async () => {
    await setup();
    seek(12);
    const button = screen.getByRole("button", { name: "Go to the nearest time with a map" });
    button.focus();
    fireEvent.click(button);
    expect(banner()).toBeNull();
    expect(document.activeElement).toHaveClass("rde-scene3d-surface");
    // also when the playhead plays out of the gap
    seek(12);
    screen.getByRole("button", { name: "Go to the nearest time with a map" }).focus();
    seek(25);
    expect(document.activeElement).toHaveClass("rde-scene3d-surface");
  });

  it("does not mind the playhead for the final map", async () => {
    await setup(SPANS, { mapTime: "final" });
    seek(15);
    expect(banner()).toBeNull();
    tell({ state: "invalid", reason: "sequence_gap", t0Ns: at(30), t1Ns: at(40) });
    expect(banner()).toHaveTextContent("messages of the voxel map are missing");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
