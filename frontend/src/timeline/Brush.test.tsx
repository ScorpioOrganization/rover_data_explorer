import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useTimeStore } from "../app/stores/timeStore";
import { S0, at } from "../test/fixtures/schema";
import { Brush } from "./Brush";
import { makeScale } from "./scale";

const session = { t0_ns: S0, t1_ns: at(600) };
const initial = useTimeStore.getState();

// ns values near 1.7e18 are doubles 256 ns apart: compare to within 1 us.
function expectNear(actual: number | null | undefined, expected: number) {
  expect(actual).not.toBeNull();
  expect(Math.abs((actual as number) - expected)).toBeLessThanOrEqual(1000);
}

function expectWindow(t0: number, t1: number) {
  const w = useTimeStore.getState().window;
  expectNear(w?.t0_ns, at(t0));
  expectNear(w?.t1_ns, at(t1));
}

beforeEach(() => {
  useTimeStore.setState(initial, true);
  // 600 s over 600 px: 1 px is 1 s; the window is px 100 to 200
  useTimeStore.getState().init(session, { t0_ns: at(100), t1_ns: at(200) });
});

function renderBrush() {
  render(
    <svg>
      <Brush scale={makeScale(session, 600)} height={24} />
    </svg>,
  );
  return screen.getByTestId("timeline-brush");
}

/** Presses at `from`, moves through `path` and releases at the last point (px). */
function drag(el: Element, from: number, ...path: number[]) {
  fireEvent.pointerDown(el, { clientX: from, button: 0, pointerId: 1 });
  for (const x of path) fireEvent.pointerMove(window, { clientX: x, pointerId: 1 });
  fireEvent.pointerUp(window, { clientX: path.at(-1) ?? from, pointerId: 1 });
}

describe("Brush", () => {
  it("drag inside moves the window by the drag distance", () => {
    const el = renderBrush();
    drag(el, 150, 160, 180);
    expectWindow(130, 230);
    // moved against the session end: the width stays
    drag(el, 180, 700);
    expectWindow(500, 600);
  });

  it("drag on the right edge resizes", () => {
    const el = renderBrush();
    drag(el, 200, 230, 260);
    expectWindow(100, 260);
    drag(el, 100, 40);
    expectWindow(40, 260);
  });

  it("drag past the session end or start keeps the other edge", () => {
    const el = renderBrush();
    drag(el, 200, 650);
    expectWindow(100, 600);
    drag(el, 100, -50);
    expectWindow(0, 600);
    // a new window drawn past the end ends at the end
    act(() => useTimeStore.getState().setWindow({ t0_ns: at(100), t1_ns: at(200) }));
    drag(el, 400, 700);
    expectWindow(400, 600);
    drag(el, 300, -20);
    expectWindow(0, 300);
  });

  it("draws a new window inside a window of the whole session", () => {
    act(() => useTimeStore.getState().resetWindow());
    const el = renderBrush();
    drag(el, 100, 150, 200);
    expectWindow(100, 200);
    // the edges of the whole session still resize
    act(() => useTimeStore.getState().resetWindow());
    drag(el, 598, 500);
    expectWindow(0, 500);
  });

  it("drag outside draws a new window", () => {
    const el = renderBrush();
    drag(el, 400, 350, 300);
    expectWindow(300, 400);
    drag(el, 20, 90);
    expectWindow(20, 90);
  });

  it("shows the window while dragging and sets it on release only", () => {
    const el = renderBrush();
    fireEvent.pointerDown(el, { clientX: 150, button: 0, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 170, pointerId: 1 });
    expectWindow(100, 200);
    const shown = screen.getByTestId("timeline-window");
    expect(Number(shown.getAttribute("x"))).toBeCloseTo(120, 3);
    fireEvent.pointerUp(window, { clientX: 170, pointerId: 1 });
    expectWindow(120, 220);
  });

  it("a click without a drag moves the playhead", () => {
    const el = renderBrush();
    drag(el, 450);
    expectNear(useTimeStore.getState().playheadNs, at(450));
    expectWindow(100, 200);
  });

  it("double click resets to the whole session", () => {
    const el = renderBrush();
    fireEvent.doubleClick(el);
    expectWindow(0, 600);
  });
});
