import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../../data/queryClient";
import type { SessionSummary } from "../../model/generated/SessionSummary";
import type { Workspace } from "../../model/generated/Workspace";
import { makeSchemaContext } from "../../model/schemaContext";
import { emptyViewSpec } from "../../model/viewSpec";
import { S0, at, testSchema } from "../../test/fixtures/schema";
import { enc, specOf } from "../../test/viewTypes";
import { registerView } from "../../views/registry";
import type { Exporter, ViewType } from "../../views/types";
import { useMenuItems } from "../menus";
import { SESSIONS_QUERY_KEY } from "../sessions/useSessions";
import { useSessionStore } from "../stores/sessionStore";
import { useTimeStore } from "../stores/timeStore";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { downloadBlob } from "../ui/download";
import {
  MAX_IMPORT_BYTES,
  exportWorkspace,
  importWorkspaceFile,
  registerExportMenu,
} from "./exportMenu";
import { useLoadState } from "./loadState";
import { turnSavingOn, workspaceSavingOff } from "./useWorkspacePersistence";

vi.mock("../ui/download", () => ({ downloadBlob: vi.fn() }));
vi.mock("../../views/exporters", () => ({ runExporter: vi.fn(async () => {}) }));
vi.mock("./useWorkspacePersistence", () => ({
  workspaceSavingOff: vi.fn(() => false),
  turnSavingOn: vi.fn(),
}));

const KEY = testSchema.session_key;

const exporter = (id: Exporter<never>["id"]): Exporter<never> => ({
  id,
  label: `views.export.${id}`,
  run: async () => {},
});

const testType: ViewType = {
  kind: "table",
  label: "views.export.csv",
  icon: "table",
  help: "view.empty",
  defaults: () => emptyViewSpec("table"),
  accepts: () => true,
  marks: [],
  shelves: [],
  Inspector: () => null,
  Renderer: () => null,
  exporters: [exporter("csv"), exporter("json")],
};
registerView(testType);
registerExportMenu();

const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
};

const toasts = () => [...document.querySelectorAll(".rde-toast")].map((e) => e.textContent ?? "");

function file(ws: unknown): File {
  return new File([JSON.stringify(ws)], "ws.rde-workspace.json", { type: "application/json" });
}

function workspace(extra: Partial<Workspace> = {}): Workspace {
  return {
    workspace_version: 1,
    name: "default",
    session_key: "elsewhere",
    layout: null,
    views: [],
    conditions: [],
    window: null,
    playhead_ns: null,
    revision: 0,
    ...extra,
  };
}

beforeEach(() => {
  vi.mocked(downloadBlob).mockClear();
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  useSessionStore.setState({ key: KEY, schema: testSchema, ctx: makeSchemaContext(testSchema) });
  useTimeStore.getState().init({ t0_ns: S0, t1_ns: at(600) + 1 });
  document.querySelector(".rde-toasts")?.remove();
  queryClient.clear();
  useLoadState.setState({ settledKey: KEY });
});

describe("exportMenu", () => {
  it("lists the selected view's exporters and the workspace entries", () => {
    const { result } = renderHook(() => useMenuItems("export"));
    const ids = () => result.current.map((i) => i.id);
    const disabled = () => result.current.filter((i) => i.disabled).map((i) => i.id);
    // without a selected view: the usual exporters, disabled
    expect(ids()).toEqual([
      "export.view.png",
      "export.view.svg",
      "export.view.csv",
      "export.view.json",
      "export.workspace",
      "import.workspace",
    ]);
    expect(disabled()).toEqual([
      "export.view.png",
      "export.view.svg",
      "export.view.csv",
      "export.view.json",
    ]);

    act(() => {
      const id = useWorkspaceStore.getState().addView(specOf("table", { y: [enc("a.b")] }));
      useWorkspaceStore.getState().selectView(id);
    });
    expect(ids()).toEqual([
      "export.view.csv",
      "export.view.json",
      "export.workspace",
      "import.workspace",
    ]);
    expect(disabled()).toEqual([]);
    expect(result.current[0]?.label).toBe("views.export.csv");

    act(() => useWorkspaceStore.getState().selectView(null));
    expect(disabled()).toHaveLength(4);
  });

  it("workspace export downloads pretty JSON with the file name", async () => {
    const summary = { key: KEY, name: "2026-11-29_10:00:00" } as SessionSummary;
    queryClient.setQueryData(SESSIONS_QUERY_KEY, [summary]);
    useWorkspaceStore.getState().addView(specOf("timeseries", { y: [enc("vesc1_current.data")] }));
    exportWorkspace();
    expect(downloadBlob).toHaveBeenCalledTimes(1);
    const [blob, name] = vi.mocked(downloadBlob).mock.calls[0] as [Blob, string];
    expect(name).toBe("2026-11-29_10-00-00.rde-workspace.json");
    const expected = JSON.stringify(useWorkspaceStore.getState().toWorkspace(KEY), null, 2);
    expect(await blob.text()).toBe(expected);
  });

  it("workspace export falls back to the session key without the session list", () => {
    exportWorkspace();
    const [, name] = vi.mocked(downloadBlob).mock.calls[0] as [Blob, string];
    expect(name).toBe(`${KEY}.rde-workspace.json`);
  });

  it("refuses an export of the empty workspace while the saved one loads", () => {
    useLoadState.setState({ settledKey: null });
    exportWorkspace();
    expect(downloadBlob).not.toHaveBeenCalled();
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatch(/still loading/);
    // edits of a session whose load failed can be exported, also while Retry waits for an answer
    useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    exportWorkspace();
    expect(downloadBlob).toHaveBeenCalledTimes(1);
  });

  it("imports a file without missing topics at once and says so", async () => {
    const view = specOf("timeseries", { y: [enc("vesc1_current.data")] });
    await importWorkspaceFile(file(workspace({ views: [view] })));
    expect(Object.keys(useWorkspaceStore.getState().views)).toEqual([view.id]);
    expect(useWorkspaceStore.getState().dirty).toBe(true);
    expect(toasts()).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a fitting import with open views asks first", async () => {
    const ws = () => useWorkspaceStore.getState();
    const mine = ws().addView(specOf("timeseries", {}));
    const view = specOf("timeseries", { y: [enc("vesc1_current.data")] });
    const choose = async (name: string) => {
      await importWorkspaceFile(file(workspace({ views: [view] })));
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain("This replaces your current views. Export them first?");
      expect(Object.keys(ws().views)).toEqual([mine]);
      fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };
    await choose("Cancel");
    expect(Object.keys(ws().views)).toEqual([mine]);
    expect(toasts()).toEqual([]);
    expect(downloadBlob).not.toHaveBeenCalled();

    // Export downloads the views of now, then imports
    await choose("Export");
    const [blob] = vi.mocked(downloadBlob).mock.calls[0] as [Blob, string];
    expect(await blob.text()).toContain(mine);
    expect(Object.keys(ws().views)).toEqual([view.id]);
    expect(toasts()).toHaveLength(1);

    ws().removeView(view.id);
    useWorkspaceStore.setState({ views: { [mine]: { ...view, id: mine } }, viewOrder: [mine] });
    await choose("Replace");
    expect(downloadBlob).toHaveBeenCalledTimes(1);
    expect(Object.keys(ws().views)).toEqual([view.id]);
  });

  it("an import question answered after another session opened does nothing", async () => {
    for (const button of ["Replace", "Export"]) {
      useSessionStore.setState({ key: KEY });
      const open = useWorkspaceStore.getState().addView(emptyViewSpec());
      await importWorkspaceFile(file(workspace()));
      useSessionStore.setState({ key: "another-session" });
      fireEvent.click(await screen.findByRole("button", { name: button }));
      expect(Object.keys(useWorkspaceStore.getState().views)).toContain(open);
      expect(downloadBlob).not.toHaveBeenCalled();
      expect(toasts()).toEqual([]);
    }
  });

  it("the import dialog closes on a session change", async () => {
    const leave = () => act(() => useLoadState.setState({ settledKey: null }));
    // the question of a fitting import over open views
    useWorkspaceStore.getState().addView(emptyViewSpec());
    await importWorkspaceFile(file(workspace({ views: [specOf("timeseries", {})] })));
    await screen.findByRole("dialog");
    leave();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // the question of an import with missing topics
    useLoadState.setState({ settledKey: KEY });
    const view = specOf("timeseries", { y: [enc("gnss_fix.latitude")] });
    await importWorkspaceFile(file(workspace({ views: [view] })));
    await screen.findByRole("dialog");
    leave();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("asks before importing a file with missing topics", async () => {
    const before = useWorkspaceStore.getState().addView(specOf("timeseries", {}));
    const view = specOf("timeseries", { y: [enc("gnss_fix.latitude")] });
    await importWorkspaceFile(file(workspace({ views: [view] })));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/gnss_fix/);
    expect(dialog.textContent).toMatch(/replaces/i);
    expect(Object.keys(useWorkspaceStore.getState().views)).toEqual([before]);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(Object.keys(useWorkspaceStore.getState().views)).toEqual([before]);

    await importWorkspaceFile(file(workspace({ views: [view] })));
    fireEvent.click(await screen.findByRole("button", { name: "Import anyway" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(Object.keys(useWorkspaceStore.getState().views)).toEqual([view.id]);
  });

  it("refuses a file above the server's body limit and reads one at it (final review m2)", async () => {
    // the server takes request bodies of at most 2 MiB (rde-server MAX_BODY_BYTES)
    expect(MAX_IMPORT_BYTES).toBe(2 * 1024 * 1024);
    await importWorkspaceFile(new File(["x".repeat(MAX_IMPORT_BYTES + 1)], "big.json"));
    expect(toasts().join()).toContain("larger than 2 MiB");
    const json = JSON.stringify(workspace());
    const padded = json + " ".repeat(MAX_IMPORT_BYTES - json.length);
    await importWorkspaceFile(new File([padded], "padded.json"));
    expect(toasts().join()).toContain("Workspace imported");
  });

  it("refuses a file that is not a workspace with a message", async () => {
    await importWorkspaceFile(new File(["hello"], "x.json"));
    await importWorkspaceFile(file(workspace({ workspace_version: 7 })));
    expect(toasts()).toHaveLength(2);
    expect(toasts()[1]).toMatch(/7/);
    expect(useWorkspaceStore.getState().views).toEqual({});
  });

  it("refuses an import until the saved workspace of the session is loaded", async () => {
    useLoadState.setState({ settledKey: null });
    const view = specOf("timeseries", { y: [enc("vesc1_current.data")] });
    await importWorkspaceFile(file(workspace({ views: [view] })));
    expect(useWorkspaceStore.getState().views).toEqual({});
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toMatch(/still loading/);
  });

  it("asks before an import while saving is off, and saves it only when told", async () => {
    vi.mocked(workspaceSavingOff).mockReturnValue(true);
    vi.mocked(turnSavingOn).mockClear();
    try {
      const view = specOf("timeseries", { y: [enc("vesc1_current.data")] });
      await importWorkspaceFile(file(workspace({ views: [view] })));
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toMatch(/could not be read/);
      expect(dialog.textContent).toMatch(/replaces/);
      fireEvent.click(screen.getByRole("button", { name: "Import and save" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(turnSavingOn).toHaveBeenCalledWith(KEY);
      expect(Object.keys(useWorkspaceStore.getState().views)).toEqual([view.id]);
      expect(useWorkspaceStore.getState().dirty).toBe(true);

      vi.mocked(turnSavingOn).mockClear();
      useWorkspaceStore.setState({ views: {}, viewOrder: [], dirty: false });
      document.querySelector(".rde-toasts")?.remove();
      await importWorkspaceFile(file(workspace({ views: [view] })));
      fireEvent.click(await screen.findByRole("button", { name: "Import without saving" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(turnSavingOn).not.toHaveBeenCalled();
      expect(Object.keys(useWorkspaceStore.getState().views)).toEqual([view.id]);
      expect(toasts().join(" ")).toMatch(/not saved/);
    } finally {
      vi.mocked(workspaceSavingOff).mockReturnValue(false);
    }
  });
});
