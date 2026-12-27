import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CAMERA } from "../camera";
import { getViewHandle } from "../../views/viewHandles";
import type { WorkerRequest } from "../protocol";
import { FakeWorker, installFakeWorker } from "../../test/fakeWorker";
import { RenderPanel, type Click, type OnClick } from "./SceneHost";
import { useRenderWorker } from "./useRenderWorker";

let offscreen: object;
beforeEach(() => {
  offscreen = installFakeWorker();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A screen of `ratio` device pixels per CSS pixel, in a browser of that user agent. */
const screenOf = (ratio: number, userAgent: string) => {
  vi.stubGlobal("devicePixelRatio", ratio);
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
};
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0";
const CHROMIUM = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/150.0 Safari/537.36";

const worker = (i = 0) => {
  const w = FakeWorker.all[i];
  if (!w) throw new Error(`no worker ${i}`);
  return w;
};
const panel = (width: number, height: number) => (
  <RenderPanel viewId="v1" width={width} height={height} />
);

describe("useRenderWorker", () => {
  it("posts init once and transfers the canvas", () => {
    const view = render(panel(300, 200));
    view.rerender(panel(300, 200));
    expect(FakeWorker.all).toHaveLength(1);
    const [init, ...rest] = worker().of("init");
    expect(rest).toEqual([]);
    expect(init?.message).toMatchObject({
      width: 300,
      height: 200,
      glueUrl: `${window.location.origin}/r3v/r3v_renderer.js`,
      wasmUrl: `${window.location.origin}/r3v/r3v_renderer_bg.wasm`,
    });
    expect(init?.transfer).toEqual([offscreen]);
  });

  it("forwards resize", () => {
    const view = render(panel(300, 200));
    expect(worker().of("resize")).toHaveLength(0);
    view.rerender(panel(400, 100));
    expect(
      worker()
        .of("resize")
        .map((p) => p.message),
    ).toEqual([{ type: "resize", width: 400, height: 100 }]);
  });

  it.each([
    ["at most one canvas pixel per CSS pixel in Firefox", FIREFOX, 2, 300, 200],
    ["a ratio under one as it is in Firefox", FIREFOX, 0.8, 240, 160],
    ["at the screen's resolution elsewhere", CHROMIUM, 2, 600, 400],
  ])("renders %s", (_, userAgent, ratio, width, height) => {
    screenOf(ratio, userAgent);
    render(panel(300, 200));
    expect(worker().of("init")[0]?.message).toMatchObject({ width, height });
  });

  it("exports at the screen's resolution, also in Firefox", () => {
    screenOf(2, FIREFOX);
    const container = { current: document.createElement("div") };
    const { result } = renderHook(() => useRenderWorker(container, 300, 200));
    expect(result.current.exportSize()).toEqual({ width: 600, height: 400 });
    // the window moved to another screen and nothing was drawn anew by React
    vi.stubGlobal("devicePixelRatio", 3);
    expect(result.current.exportSize()).toEqual({ width: 900, height: 600 });
  });

  it("asks a PNG export of the view for the screen's resolution", () => {
    screenOf(2, FIREFOX);
    render(panel(300, 200));
    act(() => worker().emit({ type: "ready" }));
    void getViewHandle("v1")?.toPng();
    expect(worker().of("export.png")[0]?.message).toMatchObject({ width: 600, height: 400 });
  });

  it("shows loading until the worker is ready", () => {
    render(panel(300, 200));
    expect(screen.getByRole("status")).toHaveTextContent(/loading/i);
    act(() => worker().emit({ type: "ready" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the fatal error panel with a reload button", () => {
    render(panel(300, 200));
    act(() => worker().emit({ type: "error", code: "device_lost", fatal: true }));
    expect(screen.getByRole("alert")).toHaveTextContent("The graphics device was lost");
    expect(worker().terminated).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /reload/i }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(FakeWorker.all).toHaveLength(2);
    expect(worker(1).of("init")).toHaveLength(1);
  });

  it("an error of the worker itself is fatal too", () => {
    render(panel(300, 200));
    act(() => void worker().dispatchEvent(new ErrorEvent("error", { message: "boom" })));
    expect(screen.getByRole("alert")).toHaveTextContent("The 3D worker failed");
    expect(screen.getByRole("alert")).not.toHaveTextContent("boom");
  });

  it("shows a non fatal error beside the picture", () => {
    render(panel(300, 200));
    act(() => {
      worker().emit({ type: "ready" });
      worker().emit({ type: "error", code: "layer_too_large", fatal: false });
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "A layer of the map is too large for the 3D view",
    );
    expect(worker().terminated).toBe(false);
  });

  it("gives the events of a module to its listeners, also from a new worker", () => {
    const container = { current: document.createElement("div") };
    const { result } = renderHook(() => useRenderWorker(container, 300, 200));
    const heard = vi.fn();
    const stop = result.current.onModule("voxels", heard);
    act(() => {
      worker().emit({ type: "module", name: "voxels", payload: 1 });
      worker().emit({ type: "module", name: "robot", payload: 2 });
    });
    act(() => result.current.reload());
    act(() => worker(1).emit({ type: "module", name: "voxels", payload: 3 }));
    stop();
    act(() => worker(1).emit({ type: "module", name: "voxels", payload: 4 }));
    expect(heard.mock.calls).toEqual([[1], [3]]);
  });

  it("takes an error back when its cause is gone, and only that one", () => {
    const container = { current: document.createElement("div") };
    const { result } = renderHook(() => useRenderWorker(container, 300, 200));
    act(() => worker().emit({ type: "error", code: "layer_too_large", fatal: false }));
    act(() => result.current.clearError("request_failed"));
    expect(result.current.error).toBe("layer_too_large");
    act(() => result.current.clearError("layer_too_large"));
    expect(result.current.error).toBeNull();
  });

  it("takes the note of a failed request back once the module that failed works again", () => {
    const container = { current: document.createElement("div") };
    const { result } = renderHook(() => useRenderWorker(container, 300, 200));
    const fail = () =>
      act(() =>
        worker().emit({ type: "error", code: "request_failed", fatal: false, module: "voxels" }),
      );
    fail();
    act(() => worker().emit({ type: "recovered", module: "robot" }));
    expect(result.current.error).toBe("request_failed");
    act(() => worker().emit({ type: "recovered", module: "voxels" }));
    expect(result.current.error).toBeNull();
    // a later error of another kind stays
    fail();
    act(() =>
      worker().emit({ type: "error", code: "layer_too_large", fatal: false, module: "voxels" }),
    );
    act(() => worker().emit({ type: "recovered", module: "voxels" }));
    expect(result.current.error).toBe("layer_too_large");
  });

  it("terminates the worker when the view closes", () => {
    const view = render(panel(300, 200));
    view.unmount();
    expect(worker().terminated).toBe(true);
  });

  it("turns and zooms the camera with the keyboard, keeping the keys from the timeline", () => {
    render(panel(300, 200));
    const surface = screen.getByRole("application", { name: /arrow keys/i });
    expect(surface).toHaveAttribute("tabindex", "0");
    const page = vi.fn();
    window.addEventListener("keydown", page);
    const camera = (key: string) => {
      fireEvent.keyDown(surface, { key });
      return worker().of("camera").at(-1)?.message as Extract<WorkerRequest, { type: "camera" }>;
    };
    expect(camera("ArrowLeft").yawDeg).toBeGreaterThan(DEFAULT_CAMERA.yawDeg);
    expect(camera("ArrowRight").yawDeg).toBeCloseTo(DEFAULT_CAMERA.yawDeg);
    expect(camera("ArrowDown").pitchDeg).toBeGreaterThan(DEFAULT_CAMERA.pitchDeg);
    expect(camera("ArrowUp").pitchDeg).toBeCloseTo(DEFAULT_CAMERA.pitchDeg);
    expect(camera("+").distance).toBeLessThan(DEFAULT_CAMERA.distance);
    expect(camera("-").distance).toBeCloseTo(DEFAULT_CAMERA.distance);
    expect(camera("=").distance).toBeLessThan(DEFAULT_CAMERA.distance);
    expect(page).not.toHaveBeenCalled();
    // other keys and browser shortcuts (zoom of the page) stay with the page
    const sent = worker().of("camera").length;
    fireEvent.keyDown(surface, { key: " " });
    fireEvent.keyDown(surface, { key: "-", ctrlKey: true });
    fireEvent.keyDown(surface, { key: "ArrowLeft", altKey: true });
    expect(page).toHaveBeenCalledTimes(3);
    expect(worker().of("camera")).toHaveLength(sent);
    window.removeEventListener("keydown", page);
  });

  it("turns the camera on drag and zooms on the wheel", () => {
    render(panel(300, 200));
    const surface = screen.getByTestId("scene3d-surface");
    fireEvent.pointerDown(surface, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(surface, { clientX: 30, clientY: 10, pointerId: 1 });
    fireEvent.pointerUp(surface, { pointerId: 1 });
    fireEvent.pointerMove(surface, { clientX: 90, clientY: 90, pointerId: 1 });
    expect(worker().of("camera")).toHaveLength(1);
    fireEvent.wheel(surface, { deltaY: 100 });
    expect(worker().of("camera")).toHaveLength(2);
  });

  it("tells a click from a drag of more than 4 px", () => {
    const clicks = vi.fn(() => false);
    render(
      <RenderPanel viewId="v1" width={300} height={200}>
        {(_scene, onClick) => <Listener onClick={onClick} listener={clicks} />}
      </RenderPanel>,
    );
    const surface = screen.getByTestId("scene3d-surface");
    surface.getBoundingClientRect = () => new DOMRect(100, 50, 200, 100);
    const press = (to: [number, number]) => {
      fireEvent.pointerDown(surface, { button: 0, clientX: 150, clientY: 75, pointerId: 1 });
      fireEvent.pointerMove(surface, { clientX: to[0], clientY: to[1], pointerId: 1 });
      fireEvent.pointerUp(surface, { clientX: to[0], clientY: to[1], pointerId: 1 });
    };
    press([153, 77]);
    const near = (v: number) => expect.closeTo(v, 9) as number;
    const ndc = [near(-0.47), near(0.46)];
    expect(clicks).toHaveBeenLastCalledWith({ ndc, x: 53, y: 27, surface });
    // a click does not turn the camera
    expect(worker().of("camera")).toHaveLength(0);
    clicks.mockClear();
    press([155, 75]);
    expect(worker().of("camera")).toHaveLength(1);
    // a drag only dismisses
    expect(clicks.mock.calls).toEqual([[null]]);
    // and coming back to where it began does not make it a click
    clicks.mockClear();
    fireEvent.pointerDown(surface, { button: 0, clientX: 150, clientY: 75, pointerId: 1 });
    fireEvent.pointerMove(surface, { clientX: 190, clientY: 75, pointerId: 1 });
    fireEvent.pointerUp(surface, { clientX: 150, clientY: 75, pointerId: 1 });
    expect(clicks.mock.calls).toEqual([[null]]);
  });

  it("picks in the middle of the picture on Enter", () => {
    const clicks = vi.fn(() => true);
    render(
      <RenderPanel viewId="v1" width={300} height={200}>
        {(_scene, onClick) => <Listener onClick={onClick} listener={clicks} />}
      </RenderPanel>,
    );
    const surface = screen.getByRole("application", { name: /Enter/ });
    surface.getBoundingClientRect = () => new DOMRect(100, 50, 200, 100);
    const page = vi.fn();
    window.addEventListener("keydown", page);
    fireEvent.keyDown(surface, { key: "Enter" });
    expect(clicks).toHaveBeenLastCalledWith({ ndc: [0, 0], x: 100, y: 50, surface });
    expect(page).not.toHaveBeenCalled();
    window.removeEventListener("keydown", page);
  });

  it("dismisses what a click opened when the camera moves or Escape is pressed", () => {
    let isOpen = true;
    const clicks = vi.fn(() => isOpen);
    render(
      <RenderPanel viewId="v1" width={300} height={200}>
        {(_scene, onClick) => <Listener onClick={onClick} listener={clicks} />}
      </RenderPanel>,
    );
    const surface = screen.getByRole("application");
    const page = vi.fn();
    window.addEventListener("keydown", page);
    fireEvent.keyDown(surface, { key: "Escape" });
    expect(page).not.toHaveBeenCalled();
    isOpen = false;
    fireEvent.keyDown(surface, { key: "Escape" });
    expect(page).toHaveBeenCalledOnce();
    window.removeEventListener("keydown", page);
    clicks.mockClear();
    fireEvent.keyDown(surface, { key: "ArrowLeft" });
    fireEvent.wheel(surface, { deltaY: 100 });
    expect(clicks.mock.calls).toEqual([[null], [null]]);
  });
});

function Listener(p: { onClick: OnClick; listener: (at: Click | null) => boolean }) {
  useEffect(() => p.onClick(p.listener), [p]);
  return null;
}
