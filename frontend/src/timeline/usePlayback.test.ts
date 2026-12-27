import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTimeStore } from "../app/stores/timeStore";
import { S0, at } from "../test/fixtures/schema";
import { usePlayback } from "./usePlayback";

const session = { t0_ns: S0, t1_ns: at(600) };
const initial = useTimeStore.getState();

// Frames of a fake requestAnimationFrame, run by hand with a timestamp in ms.
let pending = new Map<number, FrameRequestCallback>();
let nextId = 1;

function frame(ms: number) {
  const run = [...pending.values()];
  pending = new Map();
  act(() => {
    for (const cb of run) cb(ms);
  });
}

function expectNear(actual: number | null | undefined, expected: number) {
  expect(actual).not.toBeNull();
  expect(Math.abs((actual as number) - expected)).toBeLessThanOrEqual(10_000);
}

const st = () => useTimeStore.getState();

beforeEach(() => {
  useTimeStore.setState(initial, true);
  pending = new Map();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextId++;
    pending.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => pending.delete(id));
});

describe("usePlayback", () => {
  it("advances by speed times elapsed time", () => {
    st().init(session, null, at(100));
    st().setSpeed(10);
    renderHook(() => usePlayback());
    act(() => st().play());
    for (let ms = 1000; ms <= 1500; ms += 50) frame(ms);
    expectNear(st().playheadNs, at(105));
    // paused: no more frames are asked for
    act(() => st().pause());
    expect(pending.size).toBe(0);
    expectNear(st().playheadNs, at(105));
  });

  it("moves the playhead at most every 100 ms", () => {
    st().init(session, null, at(100));
    renderHook(() => usePlayback());
    act(() => st().play());
    let changes = 0;
    const stop = useTimeStore.subscribe((now, before) => {
      if (now.playheadNs !== before.playheadNs) changes++;
    });
    // 90 frames of 11 ms (a 90 Hz display): 990 ms
    for (let ms = 0; ms <= 990; ms += 11) frame(ms);
    stop();
    expect(changes).toBeGreaterThan(0);
    expect(changes).toBeLessThanOrEqual(10);
    // no time is lost: at most one step behind the 990 ms
    expect(st().playheadNs as number).toBeGreaterThanOrEqual(at(100.89) - 10_000);
    expect(st().playheadNs as number).toBeLessThanOrEqual(at(100.99) + 10_000);
  });

  it("follows a speed change and a playhead moved while playing", () => {
    st().init(session, null, at(100));
    renderHook(() => usePlayback());
    act(() => st().play());
    for (let ms = 0; ms <= 1000; ms += 250) frame(ms);
    expectNear(st().playheadNs, at(101));
    act(() => {
      st().setSpeed(2);
      st().setPlayhead(at(300));
    });
    for (let ms = 1250; ms <= 2000; ms += 250) frame(ms);
    expectNear(st().playheadNs, at(302));
  });

  it("caps a long gap between frames (hidden tab) at 250 ms", () => {
    st().init(session, null, at(100));
    st().setSpeed(60);
    renderHook(() => usePlayback());
    act(() => st().play());
    frame(0);
    frame(60_000);
    expectNear(st().playheadNs, at(115));
  });

  it("restarts from the window start when played at the session end", () => {
    st().init(session, { t0_ns: at(500), t1_ns: at(600) }, at(600));
    renderHook(() => usePlayback());
    act(() => st().play());
    expect(st().playing).toBe(true);
    expectNear(st().playheadNs, at(500));
    frame(0);
    frame(250);
    expectNear(st().playheadNs, at(500.25));
    expect(st().playing).toBe(true);
  });

  it("pages the window when the playhead leaves it", () => {
    st().init(session, { t0_ns: at(100), t1_ns: at(110) }, at(109));
    renderHook(() => usePlayback());
    act(() => st().play());
    for (let ms = 0; ms <= 2000; ms += 250) frame(ms);
    expectNear(st().playheadNs, at(111));
    expectNear(st().window?.t0_ns, at(110));
    expectNear(st().window?.t1_ns, at(120));
    // a jump past several widths pages until the playhead is inside: 60x for 250 ms is 15 s
    act(() => {
      st().setSpeed(60);
      st().setWindow({ t0_ns: at(111), t1_ns: at(112) });
    });
    frame(2250);
    expectNear(st().playheadNs, at(126));
    expectNear(st().window?.t0_ns, at(125));
    expectNear(st().window?.t1_ns, at(126));
  });

  it("pauses at the session end", () => {
    st().init(session, null, at(599));
    st().setSpeed(60);
    renderHook(() => usePlayback());
    act(() => st().play());
    frame(0);
    frame(100);
    expect(st().playing).toBe(false);
    expectNear(st().playheadNs, at(600));
    expect(pending.size).toBe(0);
  });
});
