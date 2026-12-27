import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTimeStore } from "../app/stores/timeStore";
import { S0, at } from "../test/fixtures/schema";
import { Playhead } from "./Playhead";
import { makeScale } from "./scale";
import { usePlayback } from "./usePlayback";

const session = { t0_ns: S0, t1_ns: at(600) };
// 1000 px over 600 s: px 100 is 60 s
const scale = makeScale(session, 1000);
const initial = useTimeStore.getState();
const st = () => useTimeStore.getState();

beforeEach(() => {
  useTimeStore.setState(initial, true);
  st().init(session, null, at(300));
  vi.useFakeTimers();
});

afterEach(() => vi.useRealTimers());

/** Playback on frames run by hand: the returned function runs one at `ms`. */
function playing() {
  let next: FrameRequestCallback | null = null;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    next = cb;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => (next = null));
  renderHook(() => usePlayback());
  act(() => st().play());
  return (ms: number) => act(() => next?.(ms));
}

function show() {
  render(<Playhead scale={scale} axisHeight={20} height={100} />);
  return screen.getByTestId("timeline-playhead");
}

const handle = (el: HTMLElement) => el.querySelector("path") as Element;

function expectAt(seconds: number) {
  expect(Math.abs((st().playheadNs as number) - at(seconds))).toBeLessThanOrEqual(10_000);
}

describe("Playhead", () => {
  it("is moved to its time by a transform", () => {
    const el = show();
    expect(el.style.transform).toBe("translateX(500px)");
    act(() => st().setPlayhead(at(60)));
    expect(el.style.transform).toBe("translateX(100px)");
  });

  // an animation between updates keeps the browser compositing at the display rate, which takes
  // from the 3D view
  it("is not animated, also while playing", () => {
    const el = show();
    act(() => st().play());
    expect(el.style.transition).toBe("");
  });

  it("follows the pointer at once and moves the store at most every 100 ms", () => {
    const el = show();
    fireEvent.pointerDown(handle(el), { clientX: 500, button: 0 });
    fireEvent.pointerMove(window, { clientX: 100 });
    expectAt(60);
    fireEvent.pointerMove(window, { clientX: 200 });
    fireEvent.pointerMove(window, { clientX: 300 });
    expectAt(60);
    expect(el.style.transform).toBe("translateX(300px)");
    act(() => void vi.advanceTimersByTime(100));
    expectAt(180);
    fireEvent.pointerUp(window, { clientX: 300 });
  });

  it("takes the last position when released before the next update", () => {
    const el = show();
    fireEvent.pointerDown(handle(el), { clientX: 500, button: 0 });
    fireEvent.pointerMove(window, { clientX: 100 });
    fireEvent.pointerMove(window, { clientX: 400 });
    fireEvent.pointerUp(window, { clientX: 400 });
    expectAt(240);
    expect(el.style.transform).toBe("translateX(400px)");
    // nothing of the drag is left to run
    act(() => st().setPlayhead(at(30)));
    act(() => void vi.advanceTimersByTime(500));
    expectAt(30);
    expect(el.style.transform).toBe("translateX(50px)");
  });

  it("holds playback while dragged and goes on from where it was released", () => {
    const frame = playing();
    const el = show();
    fireEvent.pointerDown(handle(el), { clientX: 500, button: 0 });
    fireEvent.pointerMove(window, { clientX: 100 });
    for (let ms = 0; ms <= 2000; ms += 100) frame(ms);
    act(() => void vi.advanceTimersByTime(2000));
    expectAt(60);
    fireEvent.pointerUp(window, { clientX: 100 });
    expectAt(60);
    expect(el.style.transform).toBe("translateX(100px)");
    frame(2100);
    expectAt(60.1);
  });

  it("stays on the axis when the pointer leaves it", () => {
    const el = show();
    fireEvent.pointerDown(handle(el), { clientX: 500, button: 0 });
    fireEvent.pointerMove(window, { clientX: 1500 });
    expect(el.style.transform).toBe("translateX(1000px)");
    fireEvent.pointerUp(window, { clientX: 1500 });
    expectAt(600);
  });
});
