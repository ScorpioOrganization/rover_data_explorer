import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { S0, at } from "../../test/fixtures/schema";
import { PLAYBACK_SPEEDS, useTimeStore } from "./timeStore";

const session = { t0_ns: S0, t1_ns: at(600) };
const initial = useTimeStore.getState();

// ns values near 1.7e18 are doubles 256 ns apart: compare to within 1 us.
function expectNear(actual: number | null | undefined, expected: number) {
  expect(actual).not.toBeNull();
  expect(Math.abs((actual as number) - expected)).toBeLessThanOrEqual(1000);
}

function expectWindow(expected: { t0_ns: number; t1_ns: number }) {
  const w = useTimeStore.getState().window;
  expectNear(w?.t0_ns, expected.t0_ns);
  expectNear(w?.t1_ns, expected.t1_ns);
}

beforeEach(() => {
  useTimeStore.setState(initial, true);
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("timeStore", () => {
  it("init sets the session, the window and the playhead", () => {
    const s = useTimeStore.getState();
    s.init(session);
    expect(useTimeStore.getState()).toMatchObject({
      session,
      window: session,
      playheadNs: null,
      playing: false,
    });
    s.init(session, { t0_ns: at(10), t1_ns: at(20) }, at(15));
    expectWindow({ t0_ns: at(10), t1_ns: at(20) });
    expectNear(useTimeStore.getState().playheadNs, at(15));
    // a saved window outside the session is clamped
    s.init(session, { t0_ns: at(-50), t1_ns: at(5000) }, at(9000));
    expectWindow(session);
    expectNear(useTimeStore.getState().playheadNs, at(600));
  });

  it("clamps the window to the session and to 100 ms", () => {
    const s = useTimeStore.getState();
    s.init(session);
    s.setWindow({ t0_ns: at(-10), t1_ns: at(20) });
    expectWindow({ t0_ns: S0, t1_ns: at(30) });
    s.setWindow({ t0_ns: at(590), t1_ns: at(620) });
    expectWindow({ t0_ns: at(570), t1_ns: at(600) });
    s.setWindow({ t0_ns: at(-100), t1_ns: at(1000) });
    expectWindow(session);
    // narrower than 100 ms: widened around its middle
    s.setWindow({ t0_ns: at(100), t1_ns: at(100.02) });
    expectWindow({ t0_ns: at(99.96), t1_ns: at(100.06) });
    // at the session start, widened and shifted inside
    s.setWindow({ t0_ns: S0, t1_ns: S0 });
    expectWindow({ t0_ns: S0, t1_ns: at(0.1) });
    // reversed ends are swapped
    s.setWindow({ t0_ns: at(30), t1_ns: at(10) });
    expectWindow({ t0_ns: at(10), t1_ns: at(30) });
    s.resetWindow();
    expectWindow(session);
  });

  it("steps by a hundredth of the window, at least 100 ms", () => {
    const s = useTimeStore.getState();
    s.init(session, { t0_ns: at(100), t1_ns: at(200) });
    s.step(1); // no playhead yet: starts at the window start
    expectNear(useTimeStore.getState().playheadNs, at(101));
    s.step(-1);
    s.step(-1);
    expectNear(useTimeStore.getState().playheadNs, at(99));
    s.setWindow({ t0_ns: at(100), t1_ns: at(105) });
    s.setPlayhead(at(100));
    s.step(1);
    expectNear(useTimeStore.getState().playheadNs, at(100.1));
    // clamped to the session
    s.setPlayhead(at(599.95));
    s.step(1);
    expectNear(useTimeStore.getState().playheadNs, at(600));
    s.setPlayhead(at(-5));
    expectNear(useTimeStore.getState().playheadNs, S0);
  });

  it("plays, pauses and sets the speed", () => {
    const s = useTimeStore.getState();
    s.init(session, { t0_ns: at(100), t1_ns: at(200) });
    s.play();
    expect(useTimeStore.getState().playing).toBe(true);
    expectNear(useTimeStore.getState().playheadNs, at(100));
    s.togglePlay();
    expect(useTimeStore.getState().playing).toBe(false);
    s.togglePlay();
    s.pause();
    expect(useTimeStore.getState().playing).toBe(false);
    expect(PLAYBACK_SPEEDS).toEqual([1, 2, 5, 10, 30, 60]);
    expect(useTimeStore.getState().speed).toBe(1);
    s.setSpeed(30);
    expect(useTimeStore.getState().speed).toBe(30);
    s.setHover(at(5));
    expect(useTimeStore.getState().hoverNs).toBe(at(5));
    s.setHover(null);
    expect(useTimeStore.getState().hoverNs).toBeNull();
  });

  it("keeps utc in localStorage and survives storage errors", async () => {
    useTimeStore.getState().setUtc(true);
    expect(useTimeStore.getState().utc).toBe(true);
    expect(localStorage.getItem("rde.utc")).toBe("true");

    vi.resetModules();
    const fresh = await import("./timeStore");
    expect(fresh.useTimeStore.getState().utc).toBe(true);

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.resetModules();
    const blocked = await import("./timeStore");
    expect(blocked.useTimeStore.getState().utc).toBe(false);
    blocked.useTimeStore.getState().setUtc(true);
    expect(blocked.useTimeStore.getState().utc).toBe(true);
  });

  it("timeMode reads the M2 value relative as since_start", async () => {
    vi.resetModules();
    expect((await import("./timeStore")).useTimeStore.getState().timeMode).toBe("clock");
    localStorage.setItem("rde.timeline.mode", "relative");
    vi.resetModules();
    expect((await import("./timeStore")).useTimeStore.getState().timeMode).toBe("since_start");
    localStorage.setItem("rde.timeline.mode", "clock");
    vi.resetModules();
    expect((await import("./timeStore")).useTimeStore.getState().timeMode).toBe("clock");
    localStorage.setItem("rde.timeline.mode", "bogus");
    vi.resetModules();
    expect((await import("./timeStore")).useTimeStore.getState().timeMode).toBe("clock");
  });

  it("setTimeMode writes relative for since_start", async () => {
    useTimeStore.getState().setTimeMode("since_start");
    expect(useTimeStore.getState().timeMode).toBe("since_start");
    expect(localStorage.getItem("rde.timeline.mode")).toBe("relative");
    useTimeStore.getState().setTimeMode("clock");
    expect(useTimeStore.getState().timeMode).toBe("clock");
    expect(localStorage.getItem("rde.timeline.mode")).toBe("clock");

    // blocked storage: "clock", and the switch still works for this page
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.resetModules();
    const blocked = await import("./timeStore");
    expect(blocked.useTimeStore.getState().timeMode).toBe("clock");
    blocked.useTimeStore.getState().setTimeMode("since_start");
    expect(blocked.useTimeStore.getState().timeMode).toBe("since_start");
  });
});
