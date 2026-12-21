import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../../data/queryClient";
import { useConditionIntervals } from "../../data/useConditionIntervals";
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
  MAX_EDIT_WAIT_MS,
  PENDING_RETRY_MAX_MS,
  SAVE_DELAY_MS,
  forgetPendingSaves,
  forgetWorkspace,
  turnSavingOn,
  useWorkspacePersistence,
  workspaceSavingOff,
} from "./useWorkspacePersistence";
import { workspaceLoaded } from "./loadState";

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
    revision: 0,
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

/** The answer of GET when no workspace is saved. */
const none = () => new Response(null, { status: 204 });

const puts = (calls: FetchCall[]) => calls.filter((c) => c.method === "PUT");
const toasts = () => [...document.querySelectorAll(".rde-toast")].map((e) => e.textContent ?? "");

beforeEach(() => {
  vi.useFakeTimers();
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  useTimeStore.getState().init({ t0_ns: S0, t1_ns: at(600) + 1 });
  document.querySelector(".rde-toasts")?.remove();
  forgetPendingSaves();
  document.body.innerHTML = "";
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
      [`GET ${PATH}`]: () => none(),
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
      [`GET ${PATH}`]: () => none(),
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
      [`GET ${PATH}`]: () => none(),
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
      [`GET ${PATH}`]: () => none(),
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
      [`GET ${PATH}`]: () => none(),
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

const KEY_B = "00000000000000000001_2026-11-30_10_00_00-0123456789ab";
const PATH_B = `/api/v1/sessions/${KEY_B}/workspaces/default`;
const schemaB = { ...testSchema, session_key: KEY_B };

function openKey(key: string) {
  const schema = key === KEY ? testSchema : schemaB;
  useSessionStore.setState({ key, schema, ctx: makeSchemaContext(schema) });
}

/** The session effects and the condition bar's query, in the order WorkspaceLayout renders them. */
function Screen() {
  return createElement(
    "div",
    null,
    createElement(function Effects() {
      useWorkspacePersistence();
      return null;
    }),
    createElement(function Bar() {
      useConditionIntervals();
      return null;
    }),
  );
}

function renderScreen() {
  const client = createQueryClient();
  return render(createElement(QueryClientProvider, { client }, createElement(Screen)));
}

describe("useWorkspacePersistence fix round 1", () => {
  it("keeps saving off when the saved workspace cannot be read", async () => {
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => Response.json({ ...saved(), workspace_version: 2 }),
      [`PUT ${PATH}`]: (c) => Response.json(c.body),
    });
    openSession();
    const hook = renderHook(() => useWorkspacePersistence());
    await flush();
    expect(useWorkspaceStore.getState().views).toEqual({});
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatch(/not saved/);
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
      useTimeStore.getState().setPlayhead(at(5));
    });
    await act(() => vi.advanceTimersByTimeAsync(5 * SAVE_DELAY_MS));
    hook.unmount();
    await flush();
    expect(puts(calls)).toHaveLength(0);
  });

  it("empties the store on close, so the next session never queries the old conditions", async () => {
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => Response.json(saved({ conditions: [condition()] })),
      [`GET ${PATH_B}`]: () => none(),
      [`POST /api/v1/sessions/${KEY}/conditions`]: () => Response.json([]),
      [`POST /api/v1/sessions/${KEY_B}/conditions`]: () => Response.json([]),
    });
    openKey(KEY);
    const a = renderScreen();
    await flush();
    expect(useWorkspaceStore.getState().conditions).toHaveLength(1);
    a.unmount();
    expect(useWorkspaceStore.getState().conditions).toEqual([]);
    expect(useWorkspaceStore.getState().views).toEqual({});
    openKey(KEY_B);
    renderScreen();
    await flush();
    await act(() => vi.advanceTimersByTimeAsync(10));
    const toB = calls.filter((c) => c.method === "POST" && c.path.includes(KEY_B));
    expect(toB).toEqual([]);
  });

  it("saves to the old session on a switch, and the new one only after its load", async () => {
    const order: string[] = [];
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => none(),
      [`PUT ${PATH}`]: (c) => Response.json(c.body),
      [`GET ${PATH_B}`]: () => {
        order.push("GET B");
        return Response.json(saved({ session_key: KEY_B, views: [] }));
      },
      [`PUT ${PATH_B}`]: (c) => {
        order.push("PUT B");
        return Response.json(c.body);
      },
    });
    openKey(KEY);
    const a = renderHook(() => useWorkspacePersistence());
    await flush();
    const viewA = specOf("timeseries", { y: [enc("vesc1_current.data")] });
    act(() => {
      useWorkspaceStore.getState().addView(viewA);
    });
    a.unmount();
    openKey(KEY_B);
    renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => useTimeStore.getState().setPlayhead(at(42)));
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    const putA = calls.filter((c) => c.method === "PUT" && c.path === PATH);
    expect(putA).toHaveLength(1);
    expect((putA[0]?.body as Workspace).views.map((v) => v.id)).toEqual([viewA.id]);
    expect(order).toEqual(["GET B", "PUT B"]);
    const putB = calls.find((c) => c.method === "PUT" && c.path === PATH_B);
    expect((putB?.body as Workspace).views).toEqual([]);
  });

  it("keeps a close-save that failed and retries it", async () => {
    let ingesting = true;
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => none(),
      [`PUT ${PATH}`]: (c) =>
        ingesting ? apiErrorResponse(409, "ingesting") : Response.json(c.body),
    });
    openSession();
    const hook = renderHook(() => useWorkspacePersistence());
    await flush();
    const view = specOf("timeseries", {});
    act(() => {
      useWorkspaceStore.getState().addView(view);
    });
    hook.unmount();
    await flush();
    expect(puts(calls)).toHaveLength(1);
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatch(/kept/);
    await act(() => vi.advanceTimersByTimeAsync(INGEST_RETRY_MS));
    await flush();
    expect(puts(calls)).toHaveLength(2);
    ingesting = false;
    await act(() => vi.advanceTimersByTimeAsync(4 * INGEST_RETRY_MS));
    await flush();
    expect(puts(calls).length).toBeGreaterThanOrEqual(3);
    const last = puts(calls).at(-1)?.body as Workspace;
    expect(last.views.map((v) => v.id)).toEqual([view.id]);
    const count = puts(calls).length;
    await act(() => vi.advanceTimersByTimeAsync(20 * INGEST_RETRY_MS));
    expect(puts(calls)).toHaveLength(count);
  });

  it("reopening a session with a pending save puts it before the load", async () => {
    let fail = true;
    const order: string[] = [];
    const view = specOf("timeseries", { y: [enc("vesc1_current.data")] });
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => {
        order.push("GET");
        const last = puts(calls).at(-1)?.body as Workspace | undefined;
        return fail || !last ? none() : Response.json(last);
      },
      [`PUT ${PATH}`]: (c) => {
        order.push("PUT");
        return fail ? apiErrorResponse(500, "internal") : Response.json(c.body);
      },
    });
    openSession();
    const first = renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(view);
    });
    first.unmount();
    await flush();
    fail = false;
    order.length = 0;
    renderHook(() => useWorkspacePersistence());
    await flush();
    expect(order.slice(0, 2)).toEqual(["PUT", "GET"]);
    expect(Object.keys(useWorkspaceStore.getState().views)).toEqual([view.id]);
  });

  it("loads a pending save it could not put, and keeps trying to save it", async () => {
    let fail = true;
    const view = specOf("timeseries", {});
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => Response.json(saved()),
      [`PUT ${PATH}`]: (c) => (fail ? apiErrorResponse(500, "internal") : Response.json(c.body)),
    });
    openSession();
    const first = renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(view);
    });
    first.unmount();
    await flush();
    renderHook(() => useWorkspacePersistence());
    await flush();
    // the server copy does not win over the edits it never got
    expect(Object.keys(useWorkspaceStore.getState().views)).toContain(view.id);
    expect(useWorkspaceStore.getState().dirty).toBe(true);
    fail = false;
    act(() => useTimeStore.getState().setPlayhead(at(7)));
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    const last = puts(calls).at(-1)?.body as Workspace;
    expect(last.views.map((v) => v.id)).toContain(view.id);
    expect(useWorkspaceStore.getState().dirty).toBe(false);
  });

  it("saves edits made while the first load ran", async () => {
    let answer: (r: Response) => void = () => {};
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => new Promise<Response>((r) => (answer = r)),
      [`PUT ${PATH}`]: (c) => Response.json(c.body),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    answer(none());
    await flush();
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(puts(calls)).toHaveLength(1);
    expect((puts(calls)[0]?.body as Workspace).views).toHaveLength(1);
  });

  it("says when the workspace of a session is loaded", async () => {
    let answer: (r: Response) => void = () => {};
    mockFetch({ [`GET ${PATH}`]: () => new Promise<Response>((r) => (answer = r)) });
    openSession();
    const hook = renderHook(() => useWorkspacePersistence());
    await flush();
    expect(workspaceLoaded(KEY)).toBe(false);
    answer(none());
    await flush();
    expect(workspaceLoaded(KEY)).toBe(true);
    expect(workspaceLoaded(KEY_B)).toBe(false);
    hook.unmount();
    expect(workspaceLoaded(KEY)).toBe(false);
  });
});

describe("useWorkspacePersistence fix round 2", () => {
  it("puts a reopened pending save only after the previous visit's save answered", async () => {
    let answerFirst: (r: Response) => void = () => {};
    let n = 0;
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => none(),
      [`PUT ${PATH}`]: (c) => {
        n += 1;
        if (n === 1) return new Promise<Response>((r) => (answerFirst = r));
        return Response.json(c.body);
      },
    });
    openSession();
    const first = renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(puts(calls)).toHaveLength(1); // in flight
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    first.unmount();
    renderHook(() => useWorkspacePersistence());
    await flush();
    expect(puts(calls)).toHaveLength(1);
    answerFirst(Response.json(puts(calls)[0]?.body));
    await flush();
    expect(puts(calls)).toHaveLength(2);
    expect((puts(calls)[1]?.body as Workspace).views).toHaveLength(2);
  });

  it("keeps a pending save that can neither be put nor loaded", async () => {
    let fail = true;
    const view = specOf("timeseries", {});
    const accepted: Workspace[] = [];
    mockFetch({
      [`GET ${PATH}`]: () => none(),
      [`PUT ${PATH}`]: (c) => {
        if (fail) return apiErrorResponse(500, "internal");
        accepted.push(c.body as Workspace);
        return Response.json(c.body);
      },
    });
    openSession();
    const first = renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(view);
    });
    first.unmount();
    await flush();
    useWorkspaceStore.setState({
      load: () => {
        throw new Error("cannot load");
      },
    });
    renderHook(() => useWorkspacePersistence());
    await flush();
    fail = false;
    await act(() => vi.advanceTimersByTimeAsync(PENDING_RETRY_MAX_MS));
    await flush();
    expect(accepted).toHaveLength(1);
    expect(accepted[0]?.views.map((v) => v.id)).toEqual([view.id]);
    expect(useWorkspaceStore.getState().views).toEqual({});
  });

  it("gives up a pending save the server refuses for good, and says so", async () => {
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => none(),
      [`PUT ${PATH}`]: () => apiErrorResponse(404, "session_not_found"),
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
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatch(/could not be saved/);
    await act(() => vi.advanceTimersByTimeAsync(5 * PENDING_RETRY_MAX_MS));
    expect(puts(calls)).toHaveLength(1);
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("turns saving on when an import replaces an unreadable saved workspace", async () => {
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => Response.json({ ...saved(), workspace_version: 2 }),
      [`PUT ${PATH}`]: (c) => Response.json(c.body),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    expect(workspaceSavingOff(KEY)).toBe(true);
    const view = specOf("timeseries", {});
    act(() => {
      useWorkspaceStore.getState().addView(view);
      turnSavingOn(KEY);
      useWorkspaceStore.setState({ dirty: true });
    });
    expect(workspaceSavingOff(KEY)).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(puts(calls)).toHaveLength(1);
    expect((puts(calls)[0]?.body as Workspace).views.map((v) => v.id)).toEqual([view.id]);
  });
});

/**
 * A server that keeps one saved workspace with its revision, as rde-server does: GET answers it
 * (204 without one), PUT compares the revision of the body with the saved one (409
 * workspace_conflict on a mismatch) and answers the saved workspace with the next revision.
 */
function revisionServer(start: Workspace | null) {
  const server = { saved: start };
  const routes = {
    [`GET ${PATH}`]: () => (server.saved ? Response.json(server.saved) : none()),
    [`PUT ${PATH}`]: (c: FetchCall) => {
      const ws = c.body as Workspace;
      const current = server.saved?.revision ?? 0;
      if (ws.revision !== current) {
        return Response.json(
          {
            error: { code: "workspace_conflict", message: "test", details: { revision: current } },
          },
          { status: 409 },
        );
      }
      server.saved = { ...ws, revision: current + 1 };
      return Response.json(server.saved);
    },
  };
  return { server, routes };
}

/** Another tab saves `ws` over the server copy (the next revision). */
function savedElsewhere(server: { saved: Workspace | null }, ws: Workspace) {
  server.saved = { ...ws, revision: (server.saved?.revision ?? 0) + 1 };
}

const CONFLICT_TEXT = "This workspace was changed in another tab or window.";
const conflictDialog = () => screen.queryByRole("dialog");

describe("workspace revision (final review I3)", () => {
  it("puts the revision it loaded and then the one each save answers", async () => {
    const { routes } = revisionServer(saved({ revision: 4 }));
    const { calls } = mockFetch(routes);
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => useTimeStore.getState().setPlayhead(at(170)));
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    act(() => useTimeStore.getState().setPlayhead(at(171)));
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(puts(calls).map((c) => (c.body as Workspace).revision)).toEqual([4, 5]);
    expect(useWorkspaceStore.getState().dirty).toBe(false);
  });

  it("puts revision 0 when the session has no saved workspace", async () => {
    const { routes, server } = revisionServer(null);
    const { calls } = mockFetch(routes);
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect((puts(calls)[0]?.body as Workspace).revision).toBe(0);
    expect(server.saved?.revision).toBe(1);
  });

  it("stops saving on a conflict and asks, without retrying", async () => {
    const { routes, server } = revisionServer(saved({ revision: 1 }));
    const { calls } = mockFetch(routes);
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    savedElsewhere(server, saved({ views: [], revision: 1 }));
    act(() => useTimeStore.getState().setPlayhead(at(170)));
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(puts(calls)).toHaveLength(1);
    expect(conflictDialog()).toHaveTextContent(CONFLICT_TEXT);
    // the other tab's copy is kept: no retry, no save of later changes
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    await act(() => vi.advanceTimersByTimeAsync(5 * PENDING_RETRY_MAX_MS));
    await flush();
    expect(puts(calls)).toHaveLength(1);
    expect(server.saved?.views).toEqual([]);
    expect(useWorkspaceStore.getState().dirty).toBe(true);
  });

  it("Load theirs loads the saved workspace and saves on from its revision", async () => {
    const { routes, server } = revisionServer(saved({ revision: 1 }));
    const { calls } = mockFetch(routes);
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    const theirs = specOf("table", { y: [enc("vesc1_current.data")] });
    savedElsewhere(server, saved({ views: [theirs], revision: 1 }));
    act(() => useTimeStore.getState().setPlayhead(at(170)));
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Load theirs" }));
    await flush();
    expect(conflictDialog()).toBeNull();
    expect(Object.keys(useWorkspaceStore.getState().views)).toEqual([theirs.id]);
    expect(useWorkspaceStore.getState().dirty).toBe(false);
    act(() => useTimeStore.getState().setPlayhead(at(180)));
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect((puts(calls).at(-1)?.body as Workspace).revision).toBe(2);
    expect(server.saved?.revision).toBe(3);
    expect(server.saved?.views.map((v) => v.id)).toEqual([theirs.id]);
  });

  it("Load theirs of a workspace this build cannot read keeps mine and asks again", async () => {
    const { routes, server } = revisionServer(saved({ revision: 1 }));
    mockFetch(routes);
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    savedElsewhere(server, { ...saved(), workspace_version: 2 });
    const mine = specOf("timeseries", {});
    act(() => {
      useWorkspaceStore.getState().addView(mine);
    });
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    const before = Object.keys(useWorkspaceStore.getState().views);
    expect(before).toContain(mine.id);
    fireEvent.click(screen.getByRole("button", { name: "Load theirs" }));
    await flush();
    // theirs cannot be shown here: mine stays on screen, unsaved, and the question comes back
    expect(Object.keys(useWorkspaceStore.getState().views)).toEqual(before);
    expect(useWorkspaceStore.getState().dirty).toBe(true);
    expect(conflictDialog()).toHaveTextContent(CONFLICT_TEXT);
    expect(server.saved?.workspace_version).toBe(2);
  });

  it("a closed question is asked again on an edit, not on a playhead move", async () => {
    const { routes, server } = revisionServer(saved({ revision: 1 }));
    mockFetch(routes);
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    savedElsewhere(server, saved({ revision: 1 }));
    act(() => useTimeStore.getState().setPlayhead(at(170)));
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await flush();
    expect(conflictDialog()).toBeNull();
    // playback moves the playhead all the time: that must not reopen the question
    act(() => useTimeStore.getState().setPlayhead(at(171)));
    await flush();
    expect(conflictDialog()).toBeNull();
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    await flush();
    expect(conflictDialog()).toHaveTextContent(CONFLICT_TEXT);
  });

  it("Keep mine overwrites the saved workspace on purpose", async () => {
    const { routes, server } = revisionServer(saved({ revision: 1 }));
    const { calls } = mockFetch(routes);
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    savedElsewhere(server, saved({ views: [], revision: 1 }));
    const mine = specOf("timeseries", {});
    act(() => {
      useWorkspaceStore.getState().addView(mine);
    });
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(conflictDialog()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    await flush();
    expect(conflictDialog()).toBeNull();
    expect(puts(calls)).toHaveLength(2);
    expect((puts(calls)[1]?.body as Workspace).revision).toBe(2);
    expect(server.saved?.revision).toBe(3);
    expect(server.saved?.views.map((v) => v.id)).toContain(mine.id);
    expect(useWorkspaceStore.getState().dirty).toBe(false);
    // saving goes on
    act(() => useTimeStore.getState().setPlayhead(at(180)));
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(server.saved?.revision).toBe(4);
  });

  it("keeps a close-save that conflicts without retrying, and the reopen asks", async () => {
    const { routes, server } = revisionServer(saved({ revision: 1 }));
    const { calls } = mockFetch(routes);
    openSession();
    const first = renderHook(() => useWorkspacePersistence());
    await flush();
    const mine = specOf("timeseries", {});
    act(() => {
      useWorkspaceStore.getState().addView(mine);
    });
    savedElsewhere(server, saved({ views: [], revision: 1 }));
    first.unmount();
    await flush();
    expect(puts(calls)).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(5 * PENDING_RETRY_MAX_MS));
    await flush();
    expect(puts(calls)).toHaveLength(1);
    // still unsaved: leaving the page asks
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    // the reopen tries once more, then shows the left changes and asks
    renderHook(() => useWorkspacePersistence());
    await flush();
    expect(puts(calls)).toHaveLength(2);
    expect(conflictDialog()).toHaveTextContent(CONFLICT_TEXT);
    expect(Object.keys(useWorkspaceStore.getState().views)).toContain(mine.id);
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    await flush();
    expect(server.saved?.views.map((v) => v.id)).toContain(mine.id);
  });

  it("an import is saved with the revision of the open session", async () => {
    const { routes } = revisionServer(saved({ revision: 6 }));
    const { calls } = mockFetch(routes);
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().load(saved({ views: [], revision: 0 }));
      useWorkspaceStore.setState({ dirty: true });
    });
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect((puts(calls)[0]?.body as Workspace).revision).toBe(6);
  });
});

describe("Remove from cache (final review m1)", () => {
  it("drops the pending close-save of the removed session", async () => {
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => none(),
      [`PUT ${PATH}`]: () => apiErrorResponse(409, "not_ingested"),
    });
    openSession();
    const first = renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    first.unmount();
    await flush();
    expect(puts(calls)).toHaveLength(1);
    forgetWorkspace(KEY);
    await act(() => vi.advanceTimersByTimeAsync(5 * PENDING_RETRY_MAX_MS));
    await flush();
    expect(puts(calls)).toHaveLength(1);
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("forgets the revision of the removed session", async () => {
    const { routes, server } = revisionServer(saved({ revision: 3 }));
    const { calls } = mockFetch(routes);
    openSession();
    const first = renderHook(() => useWorkspacePersistence());
    await flush();
    first.unmount();
    forgetWorkspace(KEY);
    // the cache (and the saved workspace) is gone, then the session is ingested again
    server.saved = null;
    renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect((puts(calls).at(-1)?.body as Workspace).revision).toBe(0);
    expect((server.saved as Workspace | null)?.revision).toBe(1);
  });

  it("drops the unsaved changes of the open session whose cache is removed", async () => {
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => none(),
      [`PUT ${PATH}`]: () => apiErrorResponse(409, "not_ingested"),
    });
    openSession();
    const hook = renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    // the picker removes the cache, then the session closes (React runs the cleanup later)
    forgetWorkspace(KEY);
    hook.unmount();
    await act(() => vi.advanceTimersByTimeAsync(5 * PENDING_RETRY_MAX_MS));
    await flush();
    expect(puts(calls)).toHaveLength(0);
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("first load and failure toasts (M3.27)", () => {
  it("Retry reruns the first load and turns saving on after a 204", async () => {
    let fail = true;
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => (fail ? apiErrorResponse(500, "internal") : none()),
      [`PUT ${PATH}`]: (c) => Response.json(c.body),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    expect(workspaceSavingOff(KEY)).toBe(true);
    expect(toasts()).toHaveLength(1);
    const retry = screen.getByRole("button", { name: "Retry" });
    fail = false;
    fireEvent.click(retry);
    // no edits while it loads again
    expect(workspaceLoaded(KEY)).toBe(false);
    await flush();
    expect(workspaceLoaded(KEY)).toBe(true);
    expect(workspaceSavingOff(KEY)).toBe(false);
    expect(toasts()).toEqual([]);
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(2);
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(puts(calls)).toHaveLength(1);
  });

  it("Retry with 204 saves the edits made after the failed load", async () => {
    let fail = true;
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => (fail ? apiErrorResponse(500, "internal") : none()),
      [`PUT ${PATH}`]: (c) => Response.json(c.body),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    const view = specOf("timeseries", {});
    act(() => {
      useWorkspaceStore.getState().addView(view);
    });
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(puts(calls)).toHaveLength(1);
    expect((puts(calls)[0]?.body as Workspace).views.map((v) => v.id)).toEqual([view.id]);
  });

  it("Retry with 200 replaces the edits made after the failed load and saves nothing", async () => {
    let fail = true;
    const ws = saved();
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => (fail ? apiErrorResponse(500, "internal") : Response.json(ws)),
      [`PUT ${PATH}`]: (c) => Response.json(c.body),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(useWorkspaceStore.getState().viewOrder).toEqual(ws.views.map((v) => v.id));
    expect(useWorkspaceStore.getState().dirty).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(5 * SAVE_DELAY_MS));
    expect(puts(calls)).toHaveLength(0);
  });

  it("an answer of Retry after the session closed changes nothing", async () => {
    let fail = true;
    let answer: (r: Response) => void = () => {};
    mockFetch({
      [`GET ${PATH}`]: () =>
        fail ? apiErrorResponse(500, "internal") : new Promise<Response>((r) => (answer = r)),
    });
    openSession();
    const hook = renderHook(() => useWorkspacePersistence());
    await flush();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    hook.unmount();
    answer(Response.json(saved()));
    await flush();
    expect(useWorkspaceStore.getState().views).toEqual({});
    expect(workspaceLoaded(KEY)).toBe(false);
    expect(toasts()).toEqual([]);
  });

  it("a failed Retry offers Retry again", async () => {
    mockFetch({ [`GET ${PATH}`]: () => apiErrorResponse(500, "internal") });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(toasts()).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(workspaceSavingOff(KEY)).toBe(true);
  });

  it("a second failure toast shows after the first one closed", async () => {
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => none(),
      [`PUT ${PATH}`]: () => apiErrorResponse(500, "internal"),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    const edit = async () => {
      act(() => {
        useWorkspaceStore.getState().addView(specOf("timeseries", {}));
      });
      await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
      await flush();
    };
    await edit();
    expect(toasts()).toHaveLength(1);
    // still shown: the same failure adds none
    await edit();
    expect(toasts()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(toasts()).toEqual([]);
    await edit();
    expect(puts(calls)).toHaveLength(3);
    expect(toasts()).toHaveLength(1);
  });

  it("the same failure after a success adds no toast while the first is up", async () => {
    let fail = true;
    mockFetch({
      [`GET ${PATH}`]: () => none(),
      [`PUT ${PATH}`]: (c) => (fail ? apiErrorResponse(500, "internal") : Response.json(c.body)),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    const edit = async () => {
      act(() => {
        useWorkspaceStore.getState().addView(specOf("timeseries", {}));
      });
      await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
      await flush();
    };
    await edit();
    fail = false;
    await edit();
    fail = true;
    await edit();
    expect(toasts()).toHaveLength(1);
  });

  it("beforeunload sets returnValue", async () => {
    mockFetch({ [`GET ${PATH}`]: () => none() });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    act(() => {
      useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    });
    const event = new Event("beforeunload", { cancelable: true });
    Object.defineProperty(event, "returnValue", { value: undefined, writable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect((event as BeforeUnloadEvent).returnValue).toBe("");
  });
});

describe("release review of v0.2", () => {
  const unload = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const addView = () => {
    const view = specOf("timeseries", {});
    act(() => {
      useWorkspaceStore.getState().addView(view);
    });
    return view;
  };
  const viewIds = (ws: Workspace | null | undefined) => ws?.views.map((v) => v.id);

  it("with saving off the page asks before it goes, and leaving says what is lost", async () => {
    const { calls } = mockFetch({ [`GET ${PATH}`]: () => apiErrorResponse(500, "internal") });
    openSession();
    const hook = renderHook(() => useWorkspacePersistence());
    await flush();
    expect(unload()).toBe(false); // nothing to lose yet
    addView();
    expect(unload()).toBe(true);
    hook.unmount();
    await flush();
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatch(/were not saved/);
    expect(unload()).toBe(false);
    expect(puts(calls)).toHaveLength(0);
  });

  it("leaving with saving off and no changes says nothing", async () => {
    mockFetch({ [`GET ${PATH}`]: () => apiErrorResponse(500, "internal") });
    openSession();
    const hook = renderHook(() => useWorkspacePersistence());
    await flush();
    hook.unmount();
    expect(toasts()).toEqual([]);
  });

  /** Playback for `ms`: the playhead moves every 50 ms. */
  const play = async (ms: number) => {
    for (let t = 0; t < ms; t += 50) {
      act(() => useTimeStore.getState().setPlayhead(at(1 + t / 1000)));
      await act(() => vi.advanceTimersByTimeAsync(50));
    }
    await flush();
  };

  it("an edit during playback is saved within the longest wait, playback alone after it", async () => {
    const { routes, server } = revisionServer(null);
    const { calls } = mockFetch(routes);
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    const view = addView();
    await play(MAX_EDIT_WAIT_MS + 100);
    expect(puts(calls)).toHaveLength(1);
    expect(viewIds(server.saved)).toEqual([view.id]);
    await play(4 * MAX_EDIT_WAIT_MS);
    expect(puts(calls)).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(puts(calls)).toHaveLength(2);
  });

  it("a failed save during playback is tried again within the longest wait", async () => {
    let fail = true;
    const { calls } = mockFetch({
      [`GET ${PATH}`]: () => none(),
      [`PUT ${PATH}`]: (c) => (fail ? apiErrorResponse(500, "internal") : Response.json(c.body)),
    });
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    addView();
    await play(MAX_EDIT_WAIT_MS + 100);
    expect(puts(calls)).toHaveLength(1);
    fail = false;
    await play(MAX_EDIT_WAIT_MS + 100);
    expect(puts(calls)).toHaveLength(2);
  });

  /** revisionServer whose next PUT is stored, but its answer never arrives. */
  function lossyServer(start: Workspace | null) {
    const { server, routes } = revisionServer(start);
    const lossy = { lose: false };
    return {
      server,
      lossy,
      routes: {
        ...routes,
        [`PUT ${PATH}`]: (c: FetchCall) => {
          const answer = routes[`PUT ${PATH}`]!(c);
          if (!lossy.lose) return answer;
          lossy.lose = false;
          throw new TypeError("connection lost");
        },
      },
    };
  }

  it("a save whose answer was lost is no conflict with another tab", async () => {
    const { server, lossy, routes } = lossyServer(saved({ revision: 3 }));
    mockFetch(routes);
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    lossy.lose = true;
    addView();
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(server.saved?.revision).toBe(4);
    const second = addView();
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(conflictDialog()).toBeNull();
    expect(server.saved?.revision).toBe(5);
    expect(viewIds(server.saved)).toContain(second.id);
    expect(useWorkspaceStore.getState().dirty).toBe(false);
  });

  it("a lost answer hides no change of another tab", async () => {
    const { server, lossy, routes } = lossyServer(null);
    mockFetch(routes);
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    lossy.lose = true;
    addView();
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    savedElsewhere(server, saved({ views: [] }));
    addView();
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    expect(conflictDialog()).toHaveTextContent(CONFLICT_TEXT);
    expect(server.saved?.views).toEqual([]);
  });

  it("a workspace marked changed after a load (import, template) asks again on a conflict", async () => {
    const { routes, server } = revisionServer(saved({ revision: 1 }));
    mockFetch(routes);
    openSession();
    renderHook(() => useWorkspacePersistence());
    await flush();
    savedElsewhere(server, saved());
    addView();
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await flush();
    expect(conflictDialog()).toBeNull();
    act(() => {
      useWorkspaceStore.getState().load(saved());
      useWorkspaceStore.setState({ dirty: true });
    });
    await flush();
    expect(conflictDialog()).toHaveTextContent(CONFLICT_TEXT);
  });

  it("a session opened again while its close-save runs loads it without a question", async () => {
    const { server, routes } = revisionServer(null);
    let release: () => void = () => {};
    const { calls } = mockFetch({
      ...routes,
      [`PUT ${PATH}`]: async (c) => {
        const answer = routes[`PUT ${PATH}`]!(c);
        await new Promise<void>((r) => (release = r));
        return answer;
      },
    });
    openSession();
    const first = renderHook(() => useWorkspacePersistence());
    await flush();
    const view = addView();
    first.unmount();
    await flush();
    expect(puts(calls)).toHaveLength(1); // in flight
    renderHook(() => useWorkspacePersistence());
    await flush();
    release();
    await flush();
    expect(conflictDialog()).toBeNull();
    expect(puts(calls)).toHaveLength(1);
    expect(viewIds(server.saved)).toEqual([view.id]);
    expect(Object.keys(useWorkspaceStore.getState().views)).toEqual([view.id]);
    expect(useWorkspaceStore.getState().dirty).toBe(false);
  });
});
