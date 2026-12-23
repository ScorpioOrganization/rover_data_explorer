import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../../data/queryClient";
import i18n from "../../i18n";
import { FakeSocket, sendIngestEvent } from "../../test/fakeSocket";
import { apiErrorResponse, mockFetch } from "../../test/fetchMock";
import { at, S0, SESSION_S, testSchema } from "../../test/fixtures/schema";
import { registerRegion, registerSessionEffect } from "../regions";
import { useSessionStore } from "../stores/sessionStore";
import { useTimeStore } from "../stores/timeStore";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { WorkspaceScreen } from "./WorkspaceScreen";
import { sessionWindow } from "../../model/time";

const KEY = testSchema.session_key;
const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
};

beforeEach(() => {
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  FakeSocket.install();
  registerSessionEffect("test", () => {});
});

function serveSchema() {
  return mockFetch({
    [`GET /api/v1/sessions/${KEY}/schema`]: () => Response.json(testSchema),
    "GET /api/v1/sessions": () => Response.json([]),
  });
}

function renderScreen(client = createQueryClient(), onNavigate = vi.fn()) {
  render(
    <QueryClientProvider client={client}>
      <WorkspaceScreen sessionKey={KEY} onNavigate={onNavigate} />
    </QueryClientProvider>,
  );
  return { client, onNavigate };
}

describe("WorkspaceScreen", () => {
  it("opens the session and sets the time range to sessionWindow(start, end)", async () => {
    serveSchema();
    renderScreen();
    await waitFor(() => expect(useSessionStore.getState().schema).toEqual(testSchema));
    // [start, end + 1), widened so a bound rounded in JSON still holds the first and last sample
    const session = sessionWindow(testSchema.start_ns, testSchema.end_ns);
    await waitFor(() => expect(useTimeStore.getState().session).toEqual(session));
    expect(useTimeStore.getState().window).toEqual(session);
    expect(useSessionStore.getState().key).toBe(KEY);
  });

  it("runs session effects once, after the time range is set, so a loaded window stays", async () => {
    serveSchema();
    const window = { t0_ns: at(100), t1_ns: at(200) };
    const seen: (object | null)[] = [];
    let mounts = 0;
    registerSessionEffect("test", () => {
      useEffect(() => {
        mounts += 1;
        seen.push(useTimeStore.getState().session);
        // what the workspace persistence (M2.20) does on open
        useWorkspaceStore.getState().load({
          workspace_version: 1,
          name: "default",
          session_key: KEY,
          layout: null,
          views: [],
          conditions: [],
          window,
          playhead_ns: at(150),
          revision: 0,
        });
      }, []);
    });
    renderScreen();
    await waitFor(() => expect(mounts).toBe(1));
    expect(seen[0]).not.toBeNull();
    // later renders do not replace the loaded window
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(mounts).toBe(1);
    expect(useTimeStore.getState().window).toEqual(window);
    expect(useTimeStore.getState().playheadNs).toBe(at(150));
    expect(useTimeStore.getState().session?.t1_ns).toBe(
      sessionWindow(S0, S0 + SESSION_S * 1e9).t1_ns,
    );
  });

  it("invalidates view and condition queries when the open session finishes an ingest", async () => {
    serveSchema();
    const client = createQueryClient();
    client.setQueryData(["view", KEY, "spec"], 1);
    client.setQueryData(["conditions", KEY, "c"], 1);
    client.setQueryData(["view", "other-key", "spec"], 1);
    client.setQueryData(["voxel-info", KEY, "vox"], 1);
    renderScreen(client);
    await waitFor(() => expect(useTimeStore.getState().session).not.toBeNull());
    const invalid = (key: unknown[]) => client.getQueryState(key)?.isInvalidated;
    expect(invalid(["view", KEY, "spec"])).toBe(false);

    sendIngestEvent(KEY, { type: "progress", fraction: 0.5 });
    expect(invalid(["view", KEY, "spec"])).toBe(false);
    sendIngestEvent(KEY, { type: "finished", ok: true });
    await waitFor(() => expect(invalid(["view", KEY, "spec"])).toBe(true));
    expect(invalid(["conditions", KEY, "c"])).toBe(true);
    expect(invalid(["voxel-info", KEY, "vox"])).toBe(true);
    expect(invalid(["view", "other-key", "spec"])).toBe(false);
  });

  it("shows the error of a session that cannot be opened", async () => {
    mockFetch({
      [`GET /api/v1/sessions/${KEY}/schema`]: () => apiErrorResponse(409, "not_ingested"),
    });
    let mounts = 0;
    registerSessionEffect("test", () => {
      useEffect(() => {
        mounts += 1;
      }, []);
    });
    const { onNavigate } = renderScreen();
    expect(await screen.findByText(i18n.t("errors.not_ingested"))).toBeInTheDocument();
    expect(mounts).toBe(0);
    act(() => screen.getByRole("button", { name: i18n.t("app.sessions") }).click());
    expect(onNavigate).toHaveBeenCalledWith({ screen: "sessions" });
  });

  it("renders the regions and hides, shows and resizes the side columns", async () => {
    serveSchema();
    registerRegion("datatree", () => <p>tree region</p>);
    registerRegion("docking", () => <p>docking region</p>);
    registerRegion("inspector", () => <p>inspector region</p>);
    registerRegion("conditionbar", () => <p>condition region</p>);
    registerRegion("timeline", () => <p>timeline region</p>);
    renderScreen();
    for (const name of ["tree", "docking", "inspector", "condition", "timeline"]) {
      expect(await screen.findByText(`${name} region`)).toBeInTheDocument();
    }

    const t = (key: string) => i18n.t(key);
    fireEvent.click(screen.getByRole("button", { name: t("app.column.hideTree") }));
    expect(screen.queryByText("tree region")).toBeNull();
    expect(screen.queryByRole("separator", { name: t("app.column.resizeTree") })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("app.column.showTree") }));
    expect(screen.getByText("tree region")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: t("app.column.hideInspector") }));
    expect(screen.queryByText("inspector region")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("app.column.showInspector") }));
    expect(screen.getByText("inspector region")).toBeInTheDocument();

    // keyboard resize: Right widens the data tree, Left widens the inspector
    const tree = screen.getByRole("separator", { name: t("app.column.resizeTree") });
    const before = Number(tree.getAttribute("aria-valuenow"));
    fireEvent.keyDown(tree, { key: "ArrowRight" });
    expect(Number(tree.getAttribute("aria-valuenow"))).toBeGreaterThan(before);
    const inspector = screen.getByRole("separator", { name: t("app.column.resizeInspector") });
    const wide = Number(inspector.getAttribute("aria-valuenow"));
    fireEvent.keyDown(inspector, { key: "ArrowLeft" });
    expect(Number(inspector.getAttribute("aria-valuenow"))).toBeGreaterThan(wide);
  });
});
