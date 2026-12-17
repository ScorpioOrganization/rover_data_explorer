import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../app/plugins";
import { exportWorkspace } from "../../app/persistence/exportMenu";
import { workspaceLoaded, workspaceSavingOff } from "../../app/persistence/useWorkspacePersistence";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { createQueryClient } from "../../data/queryClient";
import type { BindResult } from "../../model/generated/BindResult";
import { makeSchemaContext } from "../../model/schemaContext";
import { sessionWindow } from "../../model/time";
import { emptyViewSpec } from "../../model/viewSpec";
import { apiErrorResponse, mockFetch } from "../../test/fetchMock";
import { TEST_SCHEMA } from "../../views/common2d/testSchema";
import { bindResult, boundView, template, unbound } from "./fixtures";
import { TemplateDialog } from "./TemplateDialog";

vi.mock("../../app/persistence/useWorkspacePersistence", async (original) => ({
  ...(await original<object>()),
  workspaceLoaded: vi.fn(() => true),
  workspaceSavingOff: vi.fn(() => false),
}));
vi.mock("../../app/persistence/exportMenu", async (original) => ({
  ...(await original<object>()),
  exportWorkspace: vi.fn(),
}));

const KEY = TEST_SCHEMA.session_key;
const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
};
const ws = () => useWorkspaceStore.getState();
const viewIds = () => Object.keys(ws().views);

beforeEach(() => {
  vi.mocked(workspaceLoaded).mockReturnValue(true);
  vi.mocked(workspaceSavingOff).mockReturnValue(false);
  vi.mocked(exportWorkspace).mockClear();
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

const heat = boundView("v_heat", { title: "Signal of the 2.4 GHz link" });
const ping = boundView("v_ping", { title: "Ping along the path" });
const RADIO = bindResult({
  views: [heat, ping],
  rows: [["v_heat", "v_ping"]],
  skipped_views: [{ view_id: "v_hist", title: "Signal distribution", reason: unbound("pose") }],
  partial_views: [
    {
      view_id: "v_ping",
      title: "Ping along the path",
      dropped: [unbound("goal"), { type: "missing_field", field: "robot_pose.speed" }],
    },
  ],
});
const NOTHING = bindResult({
  skipped_views: [{ view_id: "v_map", title: "Coverage", reason: unbound("pose") }],
});

/** Shows the dialog over the templates radio_coverage and blind_spots. */
async function show(results: Record<string, BindResult> = {}) {
  const all: Record<string, BindResult> = {
    radio_coverage: RADIO,
    blind_spots: NOTHING,
    ...results,
  };
  const ids = Object.keys(all);
  const binds = Object.entries(all).map(([id, r]) => [
    `POST /api/v1/sessions/${KEY}/templates/${id}/bind`,
    () => Response.json(r),
  ]);
  mockFetch({
    "GET /api/v1/templates": () => Response.json(ids.map(template)),
    ...Object.fromEntries(binds),
  });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={createQueryClient()}>
      <TemplateDialog open onClose={onClose} />
    </QueryClientProvider>,
  );
  await screen.findByText("2 views");
  return { onClose };
}

const card = (name: string) => within(screen.getByRole("listitem", { name }));
const apply = (name = "Radio coverage") => screen.getByRole("button", { name: `Apply ${name}` });

describe("TemplateDialog", () => {
  it("lists templates with view and skipped counts", async () => {
    await show();
    const radio = card("Radio coverage");
    expect(radio.getByText(/radio signal was weak/)).toBeInTheDocument();
    expect(radio.getByText("2 views")).toBeInTheDocument();
    expect(radio.getByText("1 view left out")).toBeInTheDocument();
    expect(await card("Blind spots").findByText("0 views")).toBeInTheDocument();
  });

  it("skipped reasons name the placeholder label", async () => {
    await show();
    expect(card("Radio coverage").getByText(/^Signal distribution/)).toHaveTextContent(
      "Signal distribution: No topic for: rover pose (PoseStamped)",
    );
  });

  it("shows partial views with dropped parts", async () => {
    await show();
    const radio = card("Radio coverage");
    expect(radio.getByText("1 view with parts left out")).toBeInTheDocument();
    const line = radio.getByText(/^Ping along the path/);
    expect(line).toHaveTextContent("No topic for: goals (path_planner_set_goal)");
    expect(line).toHaveTextContent("Field not in this session: robot_pose.speed");
  });

  it("Apply is disabled when every view is skipped", async () => {
    await show();
    await card("Blind spots").findByText("0 views");
    expect(apply("Blind spots")).toBeDisabled();
    expect(card("Blind spots").getByText(/Nothing of this template fits/)).toBeInTheDocument();
    expect(apply()).toBeEnabled();
  });

  it("Apply is disabled until the saved workspace has loaded", async () => {
    vi.mocked(workspaceLoaded).mockReturnValue(false);
    await show();
    expect(apply()).toBeDisabled();
    expect(screen.getAllByText(/still loading/).length).toBeGreaterThan(0);
    vi.mocked(workspaceLoaded).mockReturnValue(true);
    await waitFor(() => expect(apply()).toBeEnabled());
  });

  it("Apply without open views replaces at once and lays out rows", async () => {
    const { onClose } = await show();
    fireEvent.click(apply());
    expect(viewIds()).toEqual(["v_heat", "v_ping"]);
    expect(ws().dirty).toBe(true);
    const layout = JSON.stringify(ws().layout);
    expect(layout).toContain("Signal of the 2.4 GHz link");
    expect(exportWorkspace).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  describe("with open views", () => {
    const ASK = "This replaces your current views. Export them first?";
    let mine = "";
    beforeEach(() => {
      mine = ws().addView(emptyViewSpec());
      ws().markSaved();
    });

    it("Apply asks to export first", async () => {
      const { onClose } = await show();
      fireEvent.click(apply());
      expect(screen.getByText(ASK)).toBeInTheDocument();
      expect(viewIds()).toEqual([mine]);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("Export downloads the current workspace, then applies", async () => {
      let shown: string[] = [];
      vi.mocked(exportWorkspace).mockImplementationOnce(() => {
        shown = viewIds();
      });
      const { onClose } = await show();
      fireEvent.click(apply());
      fireEvent.click(screen.getByRole("button", { name: "Export" }));
      expect(exportWorkspace).toHaveBeenCalledOnce();
      expect(shown).toEqual([mine]);
      expect(viewIds()).toEqual(["v_heat", "v_ping"]);
      expect(onClose).toHaveBeenCalledOnce();
    });

    it("Replace applies without a download", async () => {
      await show();
      fireEvent.click(apply());
      fireEvent.click(screen.getByRole("button", { name: "Replace" }));
      expect(exportWorkspace).not.toHaveBeenCalled();
      expect(viewIds()).toEqual(["v_heat", "v_ping"]);
    });

    it("Cancel and Escape keep the current views", async () => {
      const { onClose } = await show();
      fireEvent.click(apply());
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByText(ASK)).toBeNull();
      fireEvent.click(apply());
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      expect(screen.queryByText(ASK)).toBeNull();
      // Escape closes the question only
      expect(onClose).not.toHaveBeenCalled();
      expect(viewIds()).toEqual([mine]);
      expect(ws().dirty).toBe(false);
    });
  });

  it("asks before an unreadable saved workspace is replaced, also without open views", async () => {
    vi.mocked(workspaceSavingOff).mockReturnValue(true);
    await show();
    fireEvent.click(apply());
    expect(screen.getByText(/could not be read/)).toBeInTheDocument();
    expect(viewIds()).toEqual([]);
    // nothing is open, so there is nothing to export
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(viewIds()).toEqual(["v_heat", "v_ping"]);
  });

  it("asks before conditions are replaced, also without open views", async () => {
    ws().addCondition(RADIO.workspace.conditions[0]!);
    await show();
    fireEvent.click(apply());
    expect(
      screen.getByText("This replaces your current conditions. Export them first?"),
    ).toBeInTheDocument();
  });

  it("says why a template could not be bound and keeps the others", async () => {
    mockFetch({
      "GET /api/v1/templates": () =>
        Response.json([template("radio_coverage"), template("blind_spots")]),
      [`POST /api/v1/sessions/${KEY}/templates/radio_coverage/bind`]: () => Response.json(RADIO),
      [`POST /api/v1/sessions/${KEY}/templates/blind_spots/bind`]: () =>
        apiErrorResponse(404, "template_not_found"),
    });
    render(
      <QueryClientProvider client={createQueryClient()}>
        <TemplateDialog open onClose={() => {}} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/This template is not installed/)).toBeInTheDocument();
    expect(await screen.findByText("2 views")).toBeInTheDocument();
    expect(apply("Blind spots")).toBeDisabled();
  });

  it("says when the server has no templates or does not answer", async () => {
    const open = () =>
      render(
        <QueryClientProvider client={createQueryClient()}>
          <TemplateDialog open onClose={() => {}} />
        </QueryClientProvider>,
      );
    mockFetch({ "GET /api/v1/templates": () => Response.json([]) });
    const first = open();
    expect(await screen.findByText("The server has no templates.")).toBeInTheDocument();
    first.unmount();
    mockFetch({ "GET /api/v1/templates": () => apiErrorResponse(400, "bad_request") });
    open();
    expect(await screen.findByText(/could not read this request/)).toBeInTheDocument();
  });
});
