import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "../../model/generated/Workspace";
import { makeSchemaContext } from "../../model/schemaContext";
import { apiErrorResponse, mockFetch, type FetchCall } from "../../test/fetchMock";
import { S0, at, testSchema } from "../../test/fixtures/schema";
import { enc, specOf } from "../../test/viewTypes";
import { useSessionStore } from "../stores/sessionStore";
import { useTimeStore } from "../stores/timeStore";
import { useWorkspaceStore } from "../stores/workspaceStore";
import {
  DEFAULT_WORKSPACE,
  INGEST_RETRY_MS,
  SAVE_DELAY_MS,
  useWorkspacePersistence,
} from "./useWorkspacePersistence";

const KEY = testSchema.session_key;
const PATH = `/api/v1/sessions/${KEY}/workspaces/default`;

const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
};

function saved(extra: Partial<Workspace> = {}): Workspace {
  return {
    workspace_version: 1,
    name: DEFAULT_WORKSPACE,
    session_key: KEY,
    layout: null,
    views: [specOf("timeseries", { y: [enc("vesc1_current.data")] })],
    conditions: [],
    window: { t0_ns: at(100), t1_ns: at(200) },
    playhead_ns: at(150),
    ...extra,
  };
}

function openSession(withSchema = true) {
  useSessionStore.setState({
    key: KEY,
    schema: withSchema ? testSchema : null,
    ctx: withSchema ? makeSchemaContext(testSchema) : null,
  });
}

/** Lets pending promises (fetch answers) settle under fake timers. */
async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

const puts = (calls: FetchCall[]) => calls.filter((c) => c.method === "PUT");
const toasts = () => [...document.querySelectorAll(".rde-toast")].map((e) => e.textContent ?? "");

beforeEach(() => {
  vi.useFakeTimers();
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  useTimeStore.getState().init({ t0_ns: S0, t1_ns: at(600) + 1 });
  document.querySelector(".rde-toasts")?.remove();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useWorkspacePersistence", () => {
  it("loads the default workspace on open", async () => {
    const ws = saved();
    mockFetch({ [`GET ${PATH}`]: () => Response.json(ws) });
    // a view of the previous session is gone at once, before the load answers
    useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    openSession();
    renderHook(() => useWorkspacePersistence());
    expect(useWorkspaceStore.getState().views).toEqual({});
    await flush();
    expect(Object.keys(useWorkspaceStore.getState().views)).toEqual([ws.views[0]?.id]);
    expect(useWorkspaceStore.getState().dirty).toBe(false);
    expect(useTimeStore.getState().window).toEqual({ t0_ns: at(100), t1_ns: at(200) });
    expect(useTimeStore.getState().playheadNs).toBe(at(150));
  });

  it("waits for the session schema before it loads", async () => {
    const { calls } = mockFetch({ [`GET ${PATH}`]: () => Response.json(saved()) });
    openSession(false);
    renderHook(() => useWorkspacePersistence());
    await flush();
    expect(calls).toHaveLength(0);
    act(() => openSession(true));
    await flush();
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
    expect(Object.keys(useWorkspaceStore.getState().views)).toHaveLength(1);
  });

  it("starts empty when the server has none", async () => {
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => apiErrorResponse(404, "workspace_not_found"),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    expect(useWorkspaceStore.getState().views).toEqual({});
    expect(useTimeStore.getState().window).toEqual({ t0_ns: S0, t1_ns: at(600) + 1 });
    await act(() => vi.advanceTimersByTimeAsync(5 * SAVE_DELAY_MS));
    expect(puts(calls)).toHaveLength(0);
    expect(toasts()).toEqual([]);
  });

  it("saves one second after the last change", async () => {
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => apiErrorResponse(404, "workspace_not_found"),
      [`PUT ${PATH}`]: (c) => Response.json(c.body),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    const store = useWorkspaceStore.getState();
    act(() => {
      store.addView(specOf("timeseries", { y: [enc("vesc1_current.data")] }));
    });
    await act(() => vi.advanceTimersByTimeAsync(250));
    act(() => store.addCondition(condition()));
    await act(() => vi.advanceTimersByTimeAsync(250));
    act(() => useTimeStore.getState().setWindow({ t0_ns: at(10), t1_ns: at(20) }));
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 10));
    expect(puts(calls)).toHaveLength(0);
    await act(() => vi.advanceTimersByTimeAsync(20));
    await flush();
    expect(puts(calls)).toHaveLength(1);
    const body = puts(calls)[0]?.body as Workspace;
    expect(body.name).toBe("default");
    expect(body.session_key).toBe(KEY);
    expect(body.views).toHaveLength(1);
    expect(body.conditions).toHaveLength(1);
    expect(body.window).toEqual({ t0_ns: at(10), t1_ns: at(20) });
    expect(useWorkspaceStore.getState().dirty).toBe(false);
  });

  it("marks the workspace changed when the playhead moves", async () => {
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => Response.json(saved()),
      [`PUT ${PATH}`]: (c) => Response.json(c.body),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => useTimeStore.getState().setPlayhead(at(170)));
    expect(useWorkspaceStore.getState().dirty).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect((puts(calls)[0]?.body as Workspace).playhead_ns).toBe(at(170));
  });

  it("shows a toast when saving fails", async () => {
    let fail = true;
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => apiErrorResponse(404, "workspace_not_found"),
      [`PUT ${PATH}`]: (c) => (fail ? apiErrorResponse(500, "internal") : Response.json(c.body)),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(puts(calls)).toHaveLength(1);
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatch(/server/i);
    expect(useWorkspaceStore.getState().dirty).toBe(true);
    // no retry by itself; the next change saves again
    await act(() => vi.advanceTimersByTimeAsync(10 * SAVE_DELAY_MS));
    expect(puts(calls)).toHaveLength(1);
    fail = false;
    act(() => useWorkspaceStore.getState().addCondition(condition()));
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(puts(calls)).toHaveLength(2);
    expect((puts(calls)[1]?.body as Workspace).views).toHaveLength(1);
    expect(useWorkspaceStore.getState().dirty).toBe(false);
  });

  it("retries while the session is being ingested and keeps the edits", async () => {
    let ingesting = true;
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => apiErrorResponse(404, "workspace_not_found"),
      [`PUT ${PATH}`]: (c) =>
        ingesting ? apiErrorResponse(409, "ingesting") : Response.json(c.body),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatch(/ingest/i);
    // the first toast is still up: a second failure shows no new one
    await act(() => vi.advanceTimersByTimeAsync(INGEST_RETRY_MS));
    await flush();
    expect(puts(calls)).toHaveLength(2);
    expect(toasts()).toHaveLength(1);
    expect(useWorkspaceStore.getState().dirty).toBe(true);
    ingesting = false;
    await act(() => vi.advanceTimersByTimeAsync(INGEST_RETRY_MS));
    await flush();
    expect(puts(calls)).toHaveLength(3);
    expect(useWorkspaceStore.getState().dirty).toBe(false);
  });

  it("does not save when the saved workspace could not be loaded", async () => {
    const { calls } = mockFetch({ [`GET ${PATH}`]: () => apiErrorResponse(500, "internal") });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    expect(toasts()).toHaveLength(1);
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    await act(() => vi.advanceTimersByTimeAsync(5 * SAVE_DELAY_MS));
    expect(puts(calls)).toHaveLength(0);
  });

  it("saves pending changes when the session closes", async () => {
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => apiErrorResponse(404, "workspace_not_found"),
      [`PUT ${PATH}`]: (c) => Response.json(c.body),
    });
    openSession();
    const hook = renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    hook.unmount();
    await flush();
    expect(puts(calls)).toHaveLength(1);
    expect((puts(calls)[0]?.body as Workspace).views).toHaveLength(1);
  });
});

function condition() {
  return {
    id: "c1",
    expr: { type: "compare" as const, field: "vesc1_current.data", op: ">" as const, value: 10 },
    min_duration_s: null,
    mode: "highlight" as const,
    enabled: true,
  };
}
