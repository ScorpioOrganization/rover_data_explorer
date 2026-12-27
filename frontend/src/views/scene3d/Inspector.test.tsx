// The 3D view's inspector, driven through the voxel hook and module to the requests they make, and
// the PNG export of the view.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../app/plugins";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { downloadBlob } from "../../app/ui/download";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { VoxelInfo } from "../../model/generated/VoxelInfo";
import { RenderPanel } from "../../scene3d/host/SceneHost";
import type { WorkerRequest } from "../../scene3d/protocol";
import { VoxelLayers } from "../../scene3d/voxels/VoxelLayers";
import { VoxelLayers as Layers } from "../../scene3d/worker/layers";
import { voxelModule } from "../../scene3d/worker/voxelModule";
import { fakeR3v } from "../../test/fakeR3v";
import { FakeWorker, installFakeWorker } from "../../test/fakeWorker";
import { mockFetch } from "../../test/fetchMock";
import { voxelCtx } from "../../test/voxels";
import { withQueryClient } from "../../test/withQueryClient";
import { runExporter } from "../exporters";
import { Scene3dInspector } from "./Inspector";
import { scene3dDefaults } from "./mark3d";

vi.mock("../../app/ui/download", () => ({ downloadBlob: vi.fn() }));
vi.mock("../../scene3d/export", () => ({
  exportPng: vi.fn(async () => new Blob(["png"], { type: "image/png" })),
}));

const ctx = voxelCtx("vox");
const T0 = ctx.startNs;
const S = 1e9;
const VOXELS = "/api/v1/sessions/k/voxels/vox";
const INFO: VoxelInfo = {
  levels: [0.02],
  voxels_per_level: [10],
  extent: { min: [0, 0, 0], max: [2, 4, 6] },
  segments: [{ t0_ns: T0, t1_ns: T0 + 100 * S, session: 7, resolution: 0.02 }],
  validity: [{ t0_ns: T0, t1_ns: T0 + 100 * S, valid: true, reason: null }],
};

const initialSession = useSessionStore.getState();
const initialTime = useTimeStore.getState();
const initialWorkspace = useWorkspaceStore.getState();
beforeEach(() => {
  vi.restoreAllMocks();
  useSessionStore.setState({ ...initialSession, key: "k", schema: ctx.schema, ctx }, true);
  useTimeStore.setState(initialTime, true);
  useTimeStore.getState().init({ t0_ns: T0, t1_ns: ctx.endNs }, null, T0 + 3 * S);
  useWorkspaceStore.setState(initialWorkspace, true);
});

/** The inspector next to the voxel layers, whose messages go to a real voxel module. */
function setup() {
  const { calls } = mockFetch({
    [`GET ${VOXELS}/info`]: () => Response.json(INFO),
    [`GET ${VOXELS}/state`]: (c) => {
      const t = c.query.get("t");
      return new Response(new Uint8Array(32_784), {
        headers: {
          "x-rde-t-ns": t === "final" ? String(T0 + 90 * S) : String(t),
          "x-rde-session": "7",
          "x-rde-sequence": "1",
          "x-rde-resolution": "0.02",
          "x-rde-lod": "0",
          "x-rde-voxels": "100",
        },
      });
    },
  });
  const fake = fakeR3v();
  const module = voxelModule({
    r3v: fake.r3v,
    renderer: fake.renderer,
    layers: new Layers(fake.r3v, fake.renderer),
    setHeightColoring: vi.fn(),
    setLevelHeight: vi.fn(),
    invalidate: () => {},
    send: () => {},
    report: (e) => {
      throw e;
    },
    recovered: () => {},
    viewProj: () => [],
  });
  const post = (r: WorkerRequest) => {
    if (r.type === "module") module.handle(r.payload);
  };
  const scene = {
    status: "ready" as const,
    post,
    onModule: () => () => {},
    clearError: () => {},
  };
  const changes: ViewSpec[] = [];
  function Both() {
    const [spec, setSpec] = useState(() => scene3dDefaults(ctx));
    const onChange = (next: ViewSpec) => {
      changes.push(next);
      setSpec(next);
    };
    return (
      <>
        <Scene3dInspector spec={spec} ctx={ctx} onChange={onChange} />
        <VoxelLayers spec={spec} ctx={ctx} scene={scene} />
      </>
    );
  }
  render(withQueryClient(<Both />));
  const states = () => calls.filter((c) => c.path === `${VOXELS}/state`);
  const style = () => changes.at(-1)?.style as Record<string, unknown>;
  return { states, style };
}

const choose = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });

describe("scene3d inspector", () => {
  it("switching map time to final requests t=final", async () => {
    const w = setup();
    await waitFor(() => expect(w.states().at(-1)?.query.get("t")).toBe(String(T0 + 3 * S)));
    choose("Map time", "final");
    await waitFor(() => expect(w.states().at(-1)?.query.get("t")).toBe("final"));
    expect(w.style()).toMatchObject({ mapTime: "final", colorMode: "height", showRobot: true });
  });

  it("switching color mode to time asks for time buckets", async () => {
    const w = setup();
    await waitFor(() => expect(w.states().length).toBeGreaterThan(0));
    expect(w.states().some((c) => c.query.has("seen_from"))).toBe(false);
    choose("Color", "time");
    await waitFor(() => expect(w.states().some((c) => c.query.has("seen_from"))).toBe(true));
  });

  it("compares with the final map in compare mode", async () => {
    const w = setup();
    await waitFor(() => expect(w.states().length).toBeGreaterThan(0));
    const control = screen.getByRole("switch", { name: "Compare with end of session" });
    expect(control.getAttribute("aria-checked")).toBe("false");
    act(() => control.click());
    expect(w.style().compareFinal).toBe(true);
    await waitFor(() => expect(w.states().at(-1)?.query.get("t")).toBe("final"));
    // the final map itself has nothing to compare with
    choose("Map time", "final");
    expect((control as HTMLButtonElement).disabled).toBe(true);
  });

  it("switches the robot, path and markers off", async () => {
    const w = setup();
    for (const [name, key] of [
      ["Show robot", "showRobot"],
      ["Show path", "showPath"],
      ["Show markers", "showMarkers"],
    ] as const) {
      const control = screen.getByRole("switch", { name });
      expect(control.getAttribute("aria-checked")).toBe("true");
      act(() => control.click());
      expect(w.style()[key]).toBe(false);
      expect(control.getAttribute("aria-checked")).toBe("false");
    }
  });

  it("shows the downsampled map until another voxel detail is chosen", async () => {
    const w = setup();
    const control = screen.getByRole("combobox", { name: "Voxel detail" });
    expect((control as HTMLSelectElement).value).toBe("downsampled");
    expect([...(control as HTMLSelectElement).options].map((o) => o.textContent)).toEqual([
      "Downsampled (8 cm)",
      "Full near the robot (2 cm)",
      "Full everywhere (2 cm)",
    ]);
    // there is no box to set
    expect(screen.queryByRole("spinbutton", { name: "Full detail box edge (m)" })).toBeNull();
    await waitFor(() => expect(w.states().length).toBe(1));
    choose("Voxel detail", "full");
    expect(w.style().voxelDetail).toBe("full");
    await waitFor(() => expect(w.states().length).toBe(2));
  });

  it("takes a crop edge of zero or more", () => {
    const w = setup();
    choose("Voxel detail", "near");
    const edge = screen.getByRole("spinbutton", { name: "Full detail box edge (m)" });
    expect((edge as HTMLInputElement).value).toBe("12");
    fireEvent.change(edge, { target: { value: "6" } });
    expect(w.style().cropEdgeM).toBe(6);
    fireEvent.change(edge, { target: { value: "-1" } });
    expect(w.style().cropEdgeM).toBe(6);
    fireEvent.change(edge, { target: { value: "0" } });
    expect(w.style().cropEdgeM).toBe(0);
  });
});

describe("png export", () => {
  it("saves the canvas as <view title>.png", async () => {
    installFakeWorker();
    const spec = { ...scene3dDefaults(ctx), id: "v3d", title: "Final map" };
    useWorkspaceStore.setState({ views: { v3d: spec }, viewOrder: ["v3d"] });
    render(<RenderPanel viewId="v3d" width={400} height={300} />);
    act(() => FakeWorker.all[0]?.emit({ type: "ready" }));
    await runExporter("v3d", "png");
    expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), "Final_map.png");
  });
});

describe("colouring settings in the inspector", () => {
  const URDF = '<robot name="r"><link name="base_footprint"/><link name="gps_link"/></robot>';

  function inspector(style: Record<string, unknown> = {}) {
    mockFetch({ "GET /robot/rover.urdf": () => new Response(URDF) });
    let spec = { ...scene3dDefaults(ctx), style: style as ViewSpec["style"] } as ViewSpec;
    const onChange = vi.fn((next: ViewSpec) => {
      spec = next;
      view.rerender(node());
    });
    const node = () => <Scene3dInspector spec={spec} ctx={ctx} onChange={onChange} />;
    const view = render(node());
    return { style: () => spec.style as Record<string, unknown> };
  }
  const select = (name: string) => screen.getByRole<HTMLSelectElement>("combobox", { name });
  const number = (name: string) => screen.getByRole("spinbutton", { name });

  it("sets the offset and the speed, and no speed of 0", () => {
    const w = inspector();
    fireEvent.change(number("Level 0 offset (m)"), { target: { value: "-1.5" } });
    fireEvent.change(number("Color change speed"), { target: { value: "4" } });
    fireEvent.change(number("Color change speed"), { target: { value: "0" } });
    expect(w.style()).toMatchObject({ levelOffsetM: -1.5, colorSpeed: 4 });
  });

  it("offers the links of the model once level 0 follows the rover", async () => {
    const w = inspector();
    expect(screen.queryByRole("combobox", { name: "Rover part" })).toBeNull();
    fireEvent.change(select("Level 0"), { target: { value: "rover" } });
    expect(w.style()).toMatchObject({ levelMode: "rover" });
    await waitFor(() => expect(select("Rover part").options).toHaveLength(2));
    expect(select("Rover part").value).toBe("base_footprint");
    fireEvent.change(select("Rover part"), { target: { value: "gps_link" } });
    expect(w.style()).toMatchObject({ levelLink: "gps_link" });
  });

  it("keeps a saved link that the model does not have", () => {
    inspector({ levelMode: "rover", levelLink: "gone_link" });
    expect(select("Rover part").value).toBe("gone_link");
  });
});
