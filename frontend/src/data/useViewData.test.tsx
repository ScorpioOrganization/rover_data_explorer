import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { useSessionStore } from "../app/stores/sessionStore";
import { useTimeStore } from "../app/stores/timeStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import type { Condition } from "../model/generated/Condition";
import type { QueryRequest } from "../model/generated/QueryRequest";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { makeSchemaContext } from "../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../model/viewSpec";
import { arrowResponse, arrowTable, f64, i64, utf8 } from "../test/arrow";
import { apiErrorResponse, mockFetch, type FetchCall } from "../test/fetchMock";
import { S0, at, testSchema } from "../test/fixtures/schema";
import { ApiError } from "./api";
import { createQueryClient } from "./queryClient";
import { ViewSizeContext, effectiveWindow, useViewData } from "./useViewData";

const KEY = testSchema.session_key;
const QUERY = `POST /api/v1/sessions/${KEY}/query`;
const session = { t0_ns: S0, t1_ns: at(600) };

const result = () =>
  arrowTable(
    { series: utf8(["vesc1_current.data"]), t_ns: i64([S0]), v: f64([1]) },
    { "rde.kind": "timeseries", "rde.downsampled": "true", "rde.bucket_ns": "1000" },
  );

function condition(id: string, enabled: boolean): Condition {
  return {
    id,
    expr: { type: "compare", field: "vesc1_current.data", op: ">", value: 10 },
    min_duration_s: null,
    mode: "only",
    enabled,
  };
}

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
  useTimeStore.getState().init(session, { t0_ns: at(100), t1_ns: at(200) });
});

function render(spec: ViewSpec, width = 800) {
  const client = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <ViewSizeContext.Provider value={{ width, height: 300 }}>{children}</ViewSizeContext.Provider>
    </QueryClientProvider>
  );
  return renderHook((p: { spec: ViewSpec }) => useViewData(p.spec), {
    wrapper,
    initialProps: { spec },
  });
}

const sent = (c: FetchCall | undefined) => c?.body as QueryRequest;
const pause = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

const currentSpec = () => addFieldToSpec(emptyViewSpec(), "vesc1_current.data");

describe("useViewData", () => {
  it("returns the table and its metadata", async () => {
    const { calls } = mockFetch({ [QUERY]: () => arrowResponse(result()) });
    const spec = currentSpec();
    const { result: hook } = render(spec, 433);
    await waitFor(() => expect(hook.current.table).not.toBeNull());
    expect(hook.current.meta).toMatchObject({
      kind: "timeseries",
      downsampled: true,
      bucketNs: 1000,
    });
    expect(hook.current.error).toBeNull();
    expect(hook.current.window).toEqual({ t0_ns: at(100), t1_ns: at(200) });
    expect(sent(calls[0])).toEqual({
      view: spec,
      window: { t0_ns: at(100), t1_ns: at(200) },
      pixel_width: 450, // rounded up to 50 px
      conditions: [],
    });
  });

  it("uses the pinned interval instead of the global window", async () => {
    const pinned = { t0_ns: at(10), t1_ns: at(20) };
    expect(
      effectiveWindow({ ...emptyViewSpec(), time: { scope: "pinned", ...pinned } }, session),
    ).toEqual(pinned);
    expect(effectiveWindow(emptyViewSpec(), session)).toEqual(session);
    const { calls } = mockFetch({ [QUERY]: () => arrowResponse(result()) });
    const { result: hook } = render({ ...currentSpec(), time: { scope: "pinned", ...pinned } });
    await waitFor(() => expect(hook.current.table).not.toBeNull());
    expect(sent(calls[0]).window).toEqual(pinned);
    // the global window does not matter for a pinned view
    act(() => useTimeStore.getState().setWindow({ t0_ns: at(300), t1_ns: at(400) }));
    await pause(250);
    expect(calls).toHaveLength(1);
  });

  it("does not refetch when only title or style change", async () => {
    const { calls } = mockFetch({ [QUERY]: () => arrowResponse(result()) });
    const spec = currentSpec();
    const { result: hook, rerender } = render(spec);
    await waitFor(() => expect(hook.current.table).not.toBeNull());
    rerender({ spec: { ...spec, title: "Currents", style: { lineWidth: 2 } } });
    await pause(250);
    expect(calls).toHaveLength(1);
    rerender({ spec: addFieldToSpec(spec, "vesc1_temperature.data") });
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it("sends workspace conditions unless the view ignores them", async () => {
    useWorkspaceStore.setState({ conditions: [condition("c1", true), condition("c2", false)] });
    const { calls } = mockFetch({ [QUERY]: () => arrowResponse(result()) });
    const spec = currentSpec();
    const { result: hook, rerender } = render(spec);
    await waitFor(() => expect(hook.current.table).not.toBeNull());
    expect(sent(calls[0]).conditions).toEqual([condition("c1", true)]);
    rerender({ spec: { ...spec, ignore_workspace_conditions: true } });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(sent(calls[1]).conditions).toEqual([]);
    // with the view ignoring them, a change of the workspace conditions does not refetch
    act(() => useWorkspaceStore.getState().addCondition(condition("c3", true)));
    await pause(250);
    expect(calls).toHaveLength(2);
  });

  it("debounces the global window by 150 ms and keeps the previous data", async () => {
    const { calls } = mockFetch({ [QUERY]: () => arrowResponse(result()) });
    const { result: hook } = render(currentSpec());
    await waitFor(() => expect(hook.current.table).not.toBeNull());
    act(() => useTimeStore.getState().setWindow({ t0_ns: at(110), t1_ns: at(210) }));
    act(() => useTimeStore.getState().setWindow({ t0_ns: at(120), t1_ns: at(220) }));
    await pause(50);
    expect(calls).toHaveLength(1);
    expect(hook.current.table).not.toBeNull(); // placeholder: previous result
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(sent(calls[1]).window).toEqual(useTimeStore.getState().window);
  });

  it("does not query a view without fields", async () => {
    const { calls } = mockFetch({ [QUERY]: () => arrowResponse(result()) });
    const { result: hook } = render(addFieldToSpec(emptyViewSpec(), "@time"));
    await pause(250);
    expect(calls).toHaveLength(0);
    expect(hook.current).toMatchObject({ table: null, meta: null, loading: false, error: null });
  });

  it("returns no data after the last field is removed", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(result()) });
    const spec = currentSpec();
    const { result: hook, rerender } = render(spec);
    await waitFor(() => expect(hook.current.table).not.toBeNull());
    rerender({ spec: { ...spec, encodings: { ...spec.encodings, y: [] } } });
    expect(hook.current).toMatchObject({ table: null, meta: null, loading: false, error: null });
  });

  it("returns no data after the session is closed", async () => {
    mockFetch({ [QUERY]: () => arrowResponse(result()) });
    const { result: hook } = render(currentSpec());
    await waitFor(() => expect(hook.current.table).not.toBeNull());
    act(() => useSessionStore.getState().close());
    expect(hook.current).toMatchObject({ table: null, meta: null, loading: false, error: null });
  });

  it("reports the API error", async () => {
    mockFetch({ [QUERY]: () => apiErrorResponse(400, "unknown_field") });
    const { result: hook } = render(currentSpec());
    await waitFor(() => expect(hook.current.error).not.toBeNull());
    expect(hook.current.error).toBeInstanceOf(ApiError);
    expect(hook.current.error?.code).toBe("unknown_field");
    expect(hook.current.loading).toBe(false);
  });

  it("gives the same error object at every render", async () => {
    // 200 with a body that is no Arrow stream: an error of the client side, not an ApiError
    mockFetch({ [QUERY]: () => new Response(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])) });
    const spec = currentSpec();
    const { result: hook, rerender } = render(spec);
    await waitFor(() => expect(hook.current.error).not.toBeNull(), { timeout: 5000 });
    const first = hook.current.error;
    expect(first?.code).toBe("unknown");
    rerender({ spec });
    expect(hook.current.error).toBe(first);
  });
});
