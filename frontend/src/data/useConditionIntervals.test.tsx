import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { useSessionStore } from "../app/stores/sessionStore";
import { useTimeStore } from "../app/stores/timeStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import type { Condition } from "../model/generated/Condition";
import type { ConditionsRequest } from "../model/generated/ConditionsRequest";
import { makeSchemaContext } from "../model/schemaContext";
import { emptyViewSpec } from "../model/viewSpec";
import { mockFetch } from "../test/fetchMock";
import { S0, at, testSchema } from "../test/fixtures/schema";
import { createQueryClient } from "./queryClient";
import { useConditionIntervals, useViewConditionIntervals } from "./useConditionIntervals";
import { sessionWindow } from "../model/time";

const KEY = testSchema.session_key;
const CONDITIONS = `POST /api/v1/sessions/${KEY}/conditions`;
const session = { t0_ns: S0, t1_ns: at(600) };

function condition(id: string, enabled = true): Condition {
  return {
    id,
    expr: { type: "compare", field: "autonomy_manager_state.state", op: "==", value: "HALT" },
    min_duration_s: null,
    mode: "highlight",
    enabled,
  };
}

const iv = (a: number, b: number) => ({ t0_ns: at(a), t1_ns: at(b) });

const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
};

beforeEach(() => {
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  useSessionStore.setState({ key: KEY, schema: testSchema, ctx: makeSchemaContext(testSchema) });
  useTimeStore.getState().init(session, iv(100, 200));
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={createQueryClient()}>{children}</QueryClientProvider>;
}

describe("useConditionIntervals", () => {
  it("splits @keep and @highlight from per condition results", async () => {
    useWorkspaceStore.setState({ conditions: [condition("c1"), condition("c2", false)] });
    const { calls } = mockFetch({
      [CONDITIONS]: () =>
        Response.json([
          { id: "c1", intervals: [iv(10, 20)] },
          { id: "@keep", intervals: [iv(0, 600)] },
          { id: "@highlight", intervals: [iv(10, 20)] },
        ]),
    });
    const { result } = renderHook(() => useConditionIntervals(), { wrapper });
    await waitFor(() => expect(result.current.keep).not.toBeNull());
    expect(result.current).toEqual({
      byId: { c1: [iv(10, 20)] },
      errors: {},
      keep: [iv(0, 600)],
      highlight: [iv(10, 20)],
      loading: false,
      error: null,
    });
    // enabled workspace conditions over the whole session
    expect(calls[0]?.body).toEqual({
      conditions: [condition("c1")],
      window: sessionWindow(S0, at(600)),
    } satisfies ConditionsRequest);
  });

  it("removeCondition removes the id from byId, also before the next answer", async () => {
    useWorkspaceStore.setState({ conditions: [condition("c1"), condition("c2")] });
    let first = true;
    mockFetch({
      [CONDITIONS]: () => {
        if (!first) return new Promise<Response>(() => {});
        first = false;
        return Response.json([
          { id: "c1", intervals: [iv(10, 20)] },
          { id: "c2", error: { code: "bad_value", message: "x" }, intervals: [] },
        ]);
      },
    });
    const { result } = renderHook(() => useConditionIntervals(), { wrapper });
    await waitFor(() => expect(result.current.byId.c1).toBeDefined());
    expect(result.current.errors.c2).toBeDefined();
    act(() => useWorkspaceStore.getState().removeCondition("c2"));
    act(() => useWorkspaceStore.getState().removeCondition("c1"));
    act(() => useWorkspaceStore.getState().addCondition(condition("c3")));
    expect(Object.keys(result.current.byId)).toEqual([]);
    expect(result.current.errors).toEqual({});
  });

  it("exposes the errors by condition id", async () => {
    useWorkspaceStore.setState({ conditions: [condition("c1"), condition("c2")] });
    const error = { code: "unknown_field", message: "unknown field a.b" };
    mockFetch({
      [CONDITIONS]: () =>
        Response.json([
          { id: "c1", intervals: [iv(10, 20)] },
          { id: "c2", intervals: [], error },
          { id: "@highlight", intervals: [iv(10, 20)] },
        ]),
    });
    const { result } = renderHook(() => useConditionIntervals(), { wrapper });
    await waitFor(() => expect(result.current.errors).toEqual({ c2: error }));
    expect(result.current.byId).toEqual({ c1: [iv(10, 20)] });
    expect(result.current.highlight).toEqual([iv(10, 20)]);
    expect(result.current.error).toBeNull();
  });

  it("asks nothing without enabled conditions", async () => {
    useWorkspaceStore.setState({ conditions: [condition("c1", false)] });
    const { calls } = mockFetch({});
    const { result } = renderHook(() => useConditionIntervals(), { wrapper });
    await new Promise((r) => setTimeout(r, 200));
    expect(calls).toHaveLength(0);
    expect(result.current).toEqual({
      byId: {},
      errors: {},
      keep: null,
      highlight: null,
      loading: false,
      error: null,
    });
  });

  it("view intervals combine workspace conditions and filters over the view window", async () => {
    useWorkspaceStore.setState({ conditions: [condition("c1")] });
    const { calls } = mockFetch({ [CONDITIONS]: () => Response.json([]) });
    const spec = { ...emptyViewSpec(), filters: [condition("f1"), condition("f2", false)] };
    const { result, rerender } = renderHook((p) => useViewConditionIntervals(p.spec), {
      wrapper,
      initialProps: { spec },
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toEqual({
      conditions: [condition("c1"), condition("f1")],
      window: iv(100, 200),
    });
    rerender({ spec: { ...spec, ignore_workspace_conditions: true } });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect((calls[1]?.body as ConditionsRequest).conditions).toEqual([condition("f1")]);
    await waitFor(() => expect(result.current.loading).toBe(false));
  });
  it("returns empty intervals once the session or the window is gone", async () => {
    useWorkspaceStore.setState({ conditions: [condition("c1")] });
    const answer = () =>
      Response.json([
        { id: "c1", intervals: [iv(10, 20)] },
        { id: "@keep", intervals: [iv(0, 600)] },
        { id: "@highlight", intervals: [iv(10, 20)] },
      ]);
    mockFetch({ [CONDITIONS]: answer });
    const empty = {
      byId: {},
      errors: {},
      keep: null,
      highlight: null,
      loading: false,
      error: null,
    };

    const whole = renderHook(() => useConditionIntervals(), { wrapper });
    await waitFor(() => expect(whole.result.current.keep).not.toBeNull());
    // session closed: no key and no ctx (so no window)
    act(() => useSessionStore.getState().close());
    expect(whole.result.current).toEqual(empty);

    useSessionStore.setState({ key: KEY, schema: testSchema, ctx: makeSchemaContext(testSchema) });
    const view = renderHook(() => useViewConditionIntervals(emptyViewSpec()), { wrapper });
    await waitFor(() => expect(view.result.current.keep).not.toBeNull());
    // the key goes away, the window stays
    act(() => useSessionStore.setState({ key: null }));
    expect(view.result.current).toEqual(empty);

    useSessionStore.setState({ key: KEY });
    const windowed = renderHook(() => useViewConditionIntervals(emptyViewSpec()), { wrapper });
    await waitFor(() => expect(windowed.result.current.keep).not.toBeNull());
    // the window goes away (time store reset), the key stays
    act(() => useTimeStore.setState({ session: null, window: null }));
    await waitFor(() => expect(windowed.result.current).toEqual(empty));
  });
});
