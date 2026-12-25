import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../app/plugins";
import {
  forgetPendingSaves,
  useWorkspacePersistence,
  workspaceSavingOff,
} from "../../app/persistence/useWorkspacePersistence";
import { workspaceLoaded } from "../../app/persistence/loadState";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { makeSchemaContext } from "../../model/schemaContext";
import { sessionWindow } from "../../model/time";
import { apiErrorResponse, mockFetch } from "../../test/fetchMock";
import { TEST_SCHEMA } from "../../views/common2d/testSchema";
import { applyTemplate } from "./applyTemplate";
import { bindResult, boundView } from "./fixtures";

const KEY = TEST_SCHEMA.session_key;
const SAVED = `/api/v1/sessions/${KEY}/workspaces/default`;
const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
};
const ws = () => useWorkspaceStore.getState();

beforeEach(() => {
  forgetPendingSaves();
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  useSessionStore.setState({
    key: KEY,
    schema: TEST_SCHEMA,
    ctx: makeSchemaContext(TEST_SCHEMA),
  });
  useTimeStore.getState().init(sessionWindow(TEST_SCHEMA.start_ns, TEST_SCHEMA.end_ns));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const saved = (revision: number) =>
  Response.json({ ...ws().toWorkspace(KEY), views: [], conditions: [], revision });

/** Opens the session with the autosave running; `get` answers the load of the saved workspace. */
async function open(get: () => Response) {
  const { calls } = mockFetch({
    [`GET ${SAVED}`]: get,
    [`PUT ${SAVED}`]: (c) => Response.json({ ...(c.body as object), revision: 8 }),
  });
  renderHook(() => useWorkspacePersistence());
  await waitFor(() => expect(workspaceLoaded(KEY)).toBe(true));
  return calls;
}

describe("applyTemplate", () => {
  it("the applied workspace is normalized and named default", async () => {
    await open(() => saved(7));
    // a path coloured by Time reads one topic: there is nothing to align
    const view = boundView("v_path", { align: "robot_pose" });
    const result = bindResult({ views: [view], rows: [["v_path"]] });
    expect(applyTemplate(KEY, result)).toBe(true);
    expect(ws().name).toBe("default");
    expect(ws().views.v_path?.align).toBeNull();
    expect(ws().layout).not.toBeNull();
    expect(ws().dirty).toBe(true);
    expect(ws().conditions).toEqual(result.workspace.conditions);
  });

  it("lays a view with style.tabOf out as a tab of the view it names", async () => {
    await open(() => saved(7));
    const first = boundView("v_path");
    const tab = { ...boundView("v_tab"), style: { tabOf: "v_path" } };
    applyTemplate(KEY, bindResult({ views: [first, tab], rows: [["v_path", "v_tab"]] }));
    const root = (ws().layout as { grid: { root: unknown } }).grid.root;
    expect(JSON.stringify(root)).toContain('"views":["v_path","v_tab"]');
  });

  it("the next save keeps the revision of the loaded workspace", async () => {
    const calls = await open(() => saved(7));
    const result = bindResult({ views: [boundView("v_path")], rows: [["v_path"]] });
    applyTemplate(KEY, result);
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true), {
      timeout: 3000,
    });
    expect(calls.find((c) => c.method === "PUT")?.body).toMatchObject({
      name: "default",
      revision: 7,
      views: [{ id: "v_path" }],
    });
  });

  it("turns saving on when the saved workspace could not be read", async () => {
    await open(() => apiErrorResponse(500, "internal"));
    expect(workspaceSavingOff(KEY)).toBe(true);
    applyTemplate(KEY, bindResult({ views: [boundView("v_path")], rows: [["v_path"]] }));
    expect(workspaceSavingOff(KEY)).toBe(false);
  });

  it("changes nothing before the saved workspace has loaded or in another session", async () => {
    const result = bindResult({ views: [boundView("v_path")], rows: [["v_path"]] });
    expect(applyTemplate(KEY, result)).toBe(false);
    await open(() => saved(7));
    expect(applyTemplate("another-session", result)).toBe(false);
    expect(ws().views).toEqual({});
    expect(ws().dirty).toBe(false);
  });
});
