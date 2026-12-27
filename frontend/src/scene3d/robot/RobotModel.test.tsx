import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { fieldInfo } from "../../test/fixtures/schema";
import { TEST_SCHEMA } from "../../views/common2d/testSchema";
import { scene3dDefaults } from "../../views/scene3d/mark3d";
import { SCENE3D_SETTINGS } from "../config";
import type { WorkerRequest } from "../protocol";
import type { RobotRequest, RobotStatus } from "./messages";
import { RobotModel } from "./RobotModel";

/** TEST_SCHEMA with a joint_states topic as the ingest writes it. */
const JOINTS = {
  ...(TEST_SCHEMA.topics[0] as (typeof TEST_SCHEMA.topics)[number]),
  entry: "joint_states",
  fields: [fieldInfo("joint_states.name", "text_list", { role: "joint_state" })],
  children: [],
};
const ctx = makeSchemaContext({
  ...TEST_SCHEMA,
  topics: [...TEST_SCHEMA.topics.filter((t) => t.entry !== "joint_states"), JOINTS],
});
const T0 = ctx.startNs;
const S = 1e9;

function setup(style: Record<string, unknown> = {}, of = ctx) {
  const posted: WorkerRequest[] = [];
  const listeners = new Set<(payload: unknown) => void>();
  const post = (r: WorkerRequest) => void posted.push(r);
  const onModule = (_name: string, listener: (payload: unknown) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const defaults = scene3dDefaults(of);
  const spec: ViewSpec = {
    ...defaults,
    style: { ...(defaults.style as Record<string, unknown>), ...style } as ViewSpec["style"],
  };
  const node = (status: "loading" | "ready", more: Record<string, unknown> = {}) => (
    <RobotModel
      spec={{
        ...spec,
        style: { ...(spec.style as Record<string, unknown>), ...more } as ViewSpec["style"],
      }}
      ctx={of}
      scene={{ status, post, onModule }}
    />
  );
  const view = render(node("loading"));
  return {
    requests: () =>
      posted.map((r) => {
        if (r.type !== "module" || r.name !== "robot") throw new Error(`odd message ${r.type}`);
        return r.payload as RobotRequest;
      }),
    ready: () => view.rerender(node("ready")),
    restyle: (more: Record<string, unknown>) => view.rerender(node("ready", more)),
    tell: (s: RobotStatus) => act(() => listeners.forEach((l) => l(s))),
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

describe("robot of the page", () => {
  it("sends the topics, with the hold of the pose, and the playhead once ready", () => {
    const w = setup();
    expect(w.requests()).toEqual([]);
    w.ready();
    expect(w.requests()).toEqual([
      {
        type: "source",
        sessionKey: "k",
        poseEntry: "robot_pose",
        jointEntry: "joint_states",
        window: { t0_ns: T0, t1_ns: ctx.endNs + 1024 },
        holdNs: 2.5 * S,
      },
      { type: "show", tNs: T0 + 3 * S, playing: false, visible: true, levelLink: null },
    ]);
  });

  it("follows the playhead after it rests", async () => {
    const w = setup();
    w.ready();
    act(() => useTimeStore.getState().setPlayhead(T0 + 5 * S));
    expect(w.requests()).toHaveLength(2);
    await act(() => vi.advanceTimersByTimeAsync(SCENE3D_SETTINGS.scrubDebounceMs));
    expect(w.requests().at(-1)).toMatchObject({ type: "show", tNs: T0 + 5 * S });
  });

  it("hides the robot when the view turns it off or is closed", () => {
    const off = setup({ showRobot: false });
    off.ready();
    expect(off.requests()).toEqual([]);
    const w = setup();
    w.ready();
    w.unmount();
    expect(w.requests().at(-1)).toEqual({ type: "hide" });
  });

  it("says when the robot cannot be fetched", () => {
    const w = setup();
    w.ready();
    w.tell({ state: "shown", tNs: T0, position: [1, 0, 0] });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByTestId("scene3d-robot").dataset.state).toBe("shown");
    w.tell({ state: "failed", code: "internal" });
    expect(screen.getByRole("status").textContent).toContain("The robot is not shown");
  });

  it("asks for the level of the link when the colors follow the rover", () => {
    const w = setup({ levelMode: "rover", levelLink: "gps_link" });
    w.ready();
    expect(w.requests().at(-1)).toMatchObject({ visible: true, levelLink: "gps_link" });
  });

  it("asks for the level also with the robot off, and shows nothing of it", () => {
    const w = setup({ showRobot: false, levelMode: "rover" });
    w.ready();
    expect(w.requests().at(-1)).toMatchObject({
      type: "show",
      visible: false,
      levelLink: "base_footprint",
    });
    w.tell({ state: "shown", tNs: T0, position: [1, 0, 0] });
    expect(screen.getByTestId("scene3d-robot").dataset.state).toBe("none");
  });

  it("keeps the source when the level, the link or the switch of the robot changes", () => {
    const w = setup();
    w.ready();
    const sources = () => w.requests().filter((r) => r.type !== "show");
    for (const [style, show] of [
      [{ levelMode: "rover" }, { visible: true, levelLink: "base_footprint" }],
      [
        { levelMode: "rover", levelLink: "gps_link" },
        { visible: true, levelLink: "gps_link" },
      ],
      [{ levelMode: "rover", showRobot: false }, { visible: false }],
      [{ levelMode: "map" }, { visible: true, levelLink: null }],
    ] as const) {
      w.restyle(style);
      expect(w.requests().at(-1)).toMatchObject({ type: "show", ...show });
      expect(sources()).toHaveLength(1);
    }
  });

  it("does not run for a level that no colour shows", () => {
    const w = setup({ showRobot: false, levelMode: "rover", colorMode: "distance" });
    w.ready();
    expect(w.requests()).toEqual([]);
  });

  it("says when the level cannot be fetched with the robot off", () => {
    const w = setup({ showRobot: false, levelMode: "rover" });
    w.ready();
    w.tell({ state: "failed", code: "internal" });
    expect(screen.getByRole("status")).toBeTruthy();
  });
});
