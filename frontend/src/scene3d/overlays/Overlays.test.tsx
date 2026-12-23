import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { TEST_SCHEMA } from "../../views/common2d/testSchema";
import { scene3dDefaults } from "../../views/scene3d/mark3d";
import { SCENE3D_SETTINGS } from "../config";
import type { WorkerRequest } from "../protocol";
import type { OverlayRequest, OverlayStatus } from "./messages";
import { Overlays } from "./Overlays";

const ctx = makeSchemaContext(TEST_SCHEMA);
const T0 = ctx.startNs;
const S = 1e9;

function setup(style: Record<string, unknown> = {}, color: string | null = null) {
  const posted: WorkerRequest[] = [];
  const listeners = new Set<(payload: unknown) => void>();
  const post = (r: WorkerRequest) => void posted.push(r);
  const onModule = (_name: string, listener: (payload: unknown) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const defaults = scene3dDefaults(ctx);
  const specOf = (more: Record<string, unknown>): ViewSpec => ({
    ...defaults,
    encodings: {
      ...defaults.encodings,
      color: color === null ? null : ({ field: color } as ViewSpec["encodings"]["color"]),
    },
    style: { ...(defaults.style as Record<string, unknown>), ...more } as ViewSpec["style"],
  });
  const node = (status: "loading" | "ready", spec: ViewSpec) => (
    <Overlays spec={spec} ctx={ctx} scene={{ status, post, onModule }} />
  );
  const view = render(node("loading", specOf(style)));
  return {
    requests: () =>
      posted.map((r) => {
        if (r.type !== "module" || r.name !== "overlay") throw new Error(`odd message ${r.type}`);
        return r.payload as OverlayRequest;
      }),
    ready: () => view.rerender(node("ready", specOf(style))),
    restyle: (more: Record<string, unknown>) => view.rerender(node("ready", specOf(more))),
    tell: (s: OverlayStatus) => act(() => listeners.forEach((l) => l(s))),
    unmount: view.unmount,
  };
}

const initialTime = useTimeStore.getState();
const initialSession = useSessionStore.getState();
beforeEach(() => {
  vi.useFakeTimers();
  useSessionStore.setState({ ...initialSession, key: "k", schema: ctx.schema, ctx }, true);
  useTimeStore.setState(initialTime, true);
  useTimeStore.getState().init({ t0_ns: T0, t1_ns: ctx.endNs }, null, T0 + 3 * S);
});
afterEach(() => vi.useRealTimers());

const shown = { showPath: true, showMarkers: true };

describe("overlays of the page", () => {
  it("sends the source and the playhead once ready", () => {
    const w = setup({}, "@time");
    expect(w.requests()).toEqual([]);
    w.ready();
    expect(w.requests()).toEqual([
      {
        type: "source",
        sessionKey: "k",
        poseEntry: "robot_pose",
        color: "@time",
        window: { t0_ns: T0, t1_ns: ctx.endNs + 1024 },
        palette: expect.any(Array),
      },
      { type: "show", tNs: T0 + 3 * S, playing: false, ...shown },
    ]);
    const [source] = w.requests();
    expect(source?.type === "source" && source.palette).toHaveLength(8);
  });

  it("follows the playhead after it rests", async () => {
    const w = setup();
    w.ready();
    act(() => useTimeStore.getState().setPlayhead(T0 + 5 * S));
    expect(w.requests()).toHaveLength(2);
    await act(() => vi.advanceTimersByTimeAsync(SCENE3D_SETTINGS.scrubDebounceMs));
    expect(w.requests().at(-1)).toEqual({
      type: "show",
      tNs: T0 + 5 * S,
      playing: false,
      ...shown,
    });
  });

  it("asks for no new source when the path or the markers are turned off", () => {
    const w = setup();
    w.ready();
    w.restyle({ showPath: false, showMarkers: true });
    expect(w.requests().filter((r) => r.type === "source")).toHaveLength(1);
    expect(w.requests().at(-1)).toMatchObject({ type: "show", showPath: false, showMarkers: true });
    w.unmount();
    expect(w.requests().at(-1)).toEqual({ type: "hide" });
  });

  it("says when the path and markers cannot be fetched", () => {
    const w = setup();
    w.ready();
    const status = { path: 4, paths: 1, goals: 2, tNs: T0, loading: false, failed: null };
    w.tell(status);
    expect(screen.queryByRole("status")).toBeNull();
    const el = screen.getByTestId("scene3d-overlays");
    expect([el.dataset.path, el.dataset.paths, el.dataset.goals]).toEqual(["4", "1", "2"]);
    w.tell({ ...status, failed: "internal" });
    expect(screen.getByRole("status").textContent).toContain("path and markers");
  });
});
