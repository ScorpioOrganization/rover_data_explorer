// A 3D view in the docking area: a renderer runs only for the views that can be seen.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../app/plugins";
import { useLoadState } from "../../app/persistence/loadState";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { DockingArea } from "../../app/workspace/DockingArea";
import { applyRows } from "../../builder/templates/applyRows";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { FakeWorker, installFakeWorker } from "../../test/fakeWorker";
import { mockFetch } from "../../test/fetchMock";
import { voxelCtx } from "../../test/voxels";
import { withQueryClient } from "../../test/withQueryClient";
import { scene3dDefaults } from "../../views/scene3d/mark3d";
import type { WorkerRequest } from "../protocol";

vi.mock("../webgpu", () => ({ detectWebGpu: async () => ({ ok: true }) }));

const ctx = voxelCtx("vox");

class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
};

beforeEach(() => {
  installFakeWorker();
  vi.stubGlobal("ResizeObserver", NoResizeObserver);
  mockFetch({});
  useSessionStore.setState({ ...initial.session, key: "k", schema: ctx.schema, ctx }, true);
  useTimeStore.setState(initial.time, true);
  useTimeStore.getState().init({ t0_ns: ctx.startNs, t1_ns: ctx.endNs }, null, ctx.startNs);
  useWorkspaceStore.setState(initial.workspace, true);
  useLoadState.setState({ settledKey: "k" });
});

const view = (id: string): ViewSpec => ({ ...scene3dDefaults(ctx), id, title: id });

/** Two 3D views, "Back" as a tab behind "Front", as the template "3D map" lays them out. */
async function twoTabs() {
  const layout = applyRows(
    [["Front", "Back"]],
    { Front: "Front", Back: "Back" },
    { Back: "Front" },
  );
  useWorkspaceStore.setState({
    views: { Front: view("Front"), Back: view("Back") },
    viewOrder: ["Front", "Back"],
    layout,
  });
  render(withQueryClient(<DockingArea />));
  await waitFor(() => expect(FakeWorker.all.length).toBeGreaterThan(0));
  await settle();
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));
const running = () => FakeWorker.all.filter((w) => !w.terminated);

async function openTab(title: string) {
  const tabs = [...document.querySelectorAll<HTMLElement>(".dv-tab")];
  const tab = tabs.find((t) => t.textContent?.includes(title));
  if (!tab) throw new Error(`no tab ${title}`);
  fireEvent.pointerDown(tab);
  fireEvent.click(tab);
  await settle();
}

type CameraRequest = Extract<WorkerRequest, { type: "camera" }>;

describe("a 3D view behind a tab", () => {
  it("has no worker, whichever tab is in front", async () => {
    await twoTabs();
    expect(FakeWorker.all).toHaveLength(1);
    await openTab("Back");
    // the renderer of the tab that went behind is gone, with its GPU memory
    expect(FakeWorker.all).toHaveLength(2);
    expect(FakeWorker.all[0]?.terminated).toBe(true);
    expect(running()).toHaveLength(1);
    await openTab("Front");
    expect(FakeWorker.all).toHaveLength(3);
    expect(running()).toHaveLength(1);
  });

  it("comes back with the camera it had", async () => {
    await twoTabs();
    fireEvent.keyDown(screen.getByTestId("scene3d-surface"), { key: "ArrowLeft" });
    const turned = FakeWorker.all[0]?.of("camera").at(-1)?.message as CameraRequest;
    await openTab("Back");
    // each view has a camera of its own
    expect(running()[0]?.of("camera")).toEqual([]);
    await openTab("Front");
    expect(
      running()[0]
        ?.of("camera")
        .map((p) => p.message),
    ).toEqual([turned]);
  });
});

describe("moving the pivot of a 3D view", () => {
  const cameras = () =>
    running()[0]
      ?.of("camera")
      .map((p) => p.message as CameraRequest) ?? [];
  const surface = () => screen.getByTestId("scene3d-surface");
  const drag = (button: number, shiftKey = false) => {
    const at = { button, shiftKey, pointerId: 1 };
    fireEvent.pointerDown(surface(), { ...at, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(surface(), { ...at, clientX: 160, clientY: 100 });
    fireEvent.pointerUp(surface(), { ...at, clientX: 160, clientY: 100 });
  };

  it.each([
    ["the right button", 2, false],
    ["the middle button", 1, false],
    ["Shift and the left button", 0, true],
  ])("pans with %s and leaves the angles", async (_, button, shift) => {
    await twoTabs();
    drag(button, shift);
    const last = cameras().at(-1);
    expect(last?.target).not.toEqual([0, 0, 0]);
    expect([last?.yawDeg, last?.pitchDeg]).toEqual([45, 35]);
  });

  it("orbits with the left button", async () => {
    await twoTabs();
    drag(0);
    expect(cameras().at(-1)?.target).toEqual([0, 0, 0]);
    expect(cameras().at(-1)?.yawDeg).not.toBe(45);
  });

  it("pans with Shift and the arrows, and Home goes back to the start", async () => {
    await twoTabs();
    fireEvent.keyDown(surface(), { key: "ArrowLeft", shiftKey: true });
    expect(cameras().at(-1)?.target).not.toEqual([0, 0, 0]);
    fireEvent.keyDown(surface(), { key: "Home" });
    expect(cameras().at(-1)).toMatchObject({ target: [0, 0, 0], yawDeg: 45, distance: 15 });
  });

  it("opens no context menu over the picture", async () => {
    await twoTabs();
    expect(fireEvent.contextMenu(surface())).toBe(false);
  });
});
