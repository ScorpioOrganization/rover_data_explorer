import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { FakeWorker, installFakeWorker } from "../../test/fakeWorker";
import { RenderPanel } from "./SceneHost";

let offscreen: object;
beforeEach(() => {
  offscreen = installFakeWorker();
});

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

  it("shows loading until the worker is ready", () => {
    render(panel(300, 200));
    expect(screen.getByRole("status")).toHaveTextContent(/loading/i);
    act(() => worker().emit({ type: "ready" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the fatal error panel with a reload button", () => {
    render(panel(300, 200));
    act(() => worker().emit({ type: "error", message: "unreachable", fatal: true }));
    expect(screen.getByRole("alert")).toHaveTextContent("unreachable");
    expect(worker().terminated).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /reload/i }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(FakeWorker.all).toHaveLength(2);
    expect(worker(1).of("init")).toHaveLength(1);
  });

  it("an error of the worker itself is fatal too", () => {
    render(panel(300, 200));
    act(() => void worker().dispatchEvent(new ErrorEvent("error", { message: "boom" })));
    expect(screen.getByRole("alert")).toHaveTextContent("boom");
  });

  it("shows a non fatal error beside the picture", () => {
    render(panel(300, 200));
    act(() => {
      worker().emit({ type: "ready" });
      worker().emit({ type: "error", message: "layer too large", fatal: false });
    });
    expect(screen.getByRole("status")).toHaveTextContent("layer too large");
    expect(worker().terminated).toBe(false);
  });

  it("terminates the worker when the view closes", () => {
    const view = render(panel(300, 200));
    view.unmount();
    expect(worker().terminated).toBe(true);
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
});
