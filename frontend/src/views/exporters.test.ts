import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../app/stores/sessionStore";
import { useTimeStore } from "../app/stores/timeStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import type { Condition } from "../model/generated/Condition";
import type { ExportRequest } from "../model/generated/ExportRequest";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { makeSchemaContext } from "../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../model/viewSpec";
import { apiErrorResponse, mockFetch } from "../test/fetchMock";
import { S0, at, testSchema } from "../test/fixtures/schema";
import { dataExporters, imageExporters, runExporter } from "./exporters";
import { registerView } from "./registry";
import type { ViewType } from "./types";
import { eventsType } from "./events";
import {
  DEFAULT_VIEW_WIDTH,
  NothingDrawnError,
  failedConditions,
  getViewHandle,
  reportFailedConditions,
  reportViewWidth,
  useRegisterViewHandle,
  viewWidth,
  type ViewHandle,
} from "./viewHandles";

const KEY = testSchema.session_key;
const EXPORT = `POST /api/v1/sessions/${KEY}/export`;

const testType: ViewType = {
  kind: "timeseries",
  label: "views.export.png",
  icon: "line",
  help: "view.timeseries",
  defaults: () => emptyViewSpec(),
  accepts: () => true,
  marks: [],
  shelves: [],
  Inspector: () => null,
  Renderer: () => null,
  exporters: [...imageExporters(), ...dataExporters()],
};
registerView(testType);
registerView(eventsType);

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

// The downloads of the page: name and blob of every <a download> clicked.
let downloads: { name: string; blob: Blob }[];

beforeEach(() => {
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  useSessionStore.setState({ key: KEY, schema: testSchema, ctx: makeSchemaContext(testSchema) });
  useTimeStore.getState().init({ t0_ns: S0, t1_ns: at(600) }, { t0_ns: at(100), t1_ns: at(200) });
  downloads = [];
  const blobs = new Map<string, Blob>();
  let n = 0;
  // jsdom has no object URLs: keep the blob of each URL so the download can be checked.
  const saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  URL.createObjectURL = (b: Blob) => {
    const url = `blob:test/${n++}`;
    blobs.set(url, b);
    return url;
  };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push({ name: this.download, blob: blobs.get(this.href) as Blob });
  });
  return () => {
    URL.createObjectURL = saved.create;
    URL.revokeObjectURL = saved.revoke;
    vi.restoreAllMocks();
    document.querySelector(".rde-toasts")?.remove();
  };
});

function addView(s: ViewSpec): string {
  return useWorkspaceStore.getState().addView(s);
}

describe("exporters", () => {
  it("data exporters call exportView with the effective window and download the file", async () => {
    const { calls } = mockFetch({
      [EXPORT]: () =>
        new Response("t_ns,v\n", {
          headers: { "Content-Disposition": 'attachment; filename="drive_current.csv"' },
        }),
    });
    useWorkspaceStore.getState().addCondition(condition("on", true));
    useWorkspaceStore.getState().addCondition(condition("off", false));
    const pinned: ViewSpec = {
      ...addFieldToSpec(emptyViewSpec(), "vesc1_current.data"),
      time: { scope: "pinned", t0_ns: at(10), t1_ns: at(20) },
    };
    const id = addView(pinned);
    reportViewWidth(id, 640);
    await runExporter(id, "csv");
    expect(calls).toHaveLength(1);
    const body = calls[0]?.body as ExportRequest;
    expect(body.format).toBe("csv");
    expect(body.request.window).toEqual({ t0_ns: at(10), t1_ns: at(20) });
    expect(body.request.conditions.map((c) => c.id)).toEqual(["on"]);
    expect(body.request.pixel_width).toBe(640);
    expect(body.request.view).toEqual(pinned);
    expect(downloads).toEqual([{ name: "drive_current.csv", blob: expect.any(Blob) }]);

    // a global view exports the global window; json is the other format
    const global = addView(addFieldToSpec(emptyViewSpec(), "vesc1_current.data"));
    await runExporter(global, "json");
    const second = calls[1]?.body as ExportRequest;
    expect(second.format).toBe("json");
    expect(second.request.window).toEqual({ t0_ns: at(100), t1_ns: at(200) });
  });

  it("says that a view without a chart has no image", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const refuse = () => Promise.reject(new NothingDrawnError());
    const id = addView(addFieldToSpec(emptyViewSpec(), "vesc1_current.data"));
    renderHook(() => useRegisterViewHandle(id, { toPng: refuse, toSvg: refuse }));
    await runExporter(id, "png");
    expect(downloads).toEqual([]);
    expect(logged).not.toHaveBeenCalled();
    expect(document.querySelector(".rde-toasts")?.textContent).toContain(
      "No image: this view shows no chart.",
    );
  });

  it("refuses to export a view that leaves out a failed Only or Exclude condition", async () => {
    const { calls } = mockFetch({});
    const handle: ViewHandle = { toPng: vi.fn(async () => new Blob()), toSvg: vi.fn() };
    const id = addView(addFieldToSpec(emptyViewSpec(), "vesc1_current.data"));
    renderHook(() => useRegisterViewHandle(id, handle));
    useWorkspaceStore.getState().addCondition(condition("bad", true));
    useWorkspaceStore.getState().addCondition({ ...condition("band", true), mode: "highlight" });
    reportFailedConditions(id, ["bad", "band"]);
    for (const format of ["png", "svg", "csv", "json"] as const) await runExporter(id, format);
    expect(handle.toPng).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(downloads).toEqual([]);
    expect(document.querySelector(".rde-toasts")).toHaveTextContent("could not be evaluated");
    // a highlight removes no rows
    reportFailedConditions(id, ["band"]);
    await runExporter(id, "png");
    expect(downloads).toHaveLength(1);
  });

  it("image exporters use the registered view handle", async () => {
    const png = new Blob(["png"], { type: "image/png" });
    const svg = new Blob(["<svg/>"], { type: "image/svg+xml" });
    const handle: ViewHandle = { toPng: vi.fn(async () => png), toSvg: vi.fn(async () => svg) };
    const id = addView({ ...emptyViewSpec(), title: "Drive: current" });
    const hook = renderHook(() => useRegisterViewHandle(id, handle));
    expect(getViewHandle(id)).toBe(handle);
    await runExporter(id, "png");
    await runExporter(id, "svg");
    expect(handle.toPng).toHaveBeenCalledTimes(1);
    expect(handle.toSvg).toHaveBeenCalledTimes(1);
    expect(downloads).toEqual([
      { name: "Drive_current.png", blob: png },
      { name: "Drive_current.svg", blob: svg },
    ]);
    // the handle goes away with the renderer
    hook.unmount();
    expect(getViewHandle(id)).toBeUndefined();
  });

  it("a failed export shows the error code text in a toast", async () => {
    mockFetch({ [EXPORT]: () => apiErrorResponse(500, "internal") });
    const id = addView(addFieldToSpec(emptyViewSpec(), "vesc1_current.data"));
    await runExporter(id, "csv");
    await waitFor(() =>
      expect(document.querySelector(".rde-toast")?.textContent).toMatch(/server/i),
    );
    expect(downloads).toEqual([]);
    // an image without a handle (the renderer cannot draw one) also says so
    vi.spyOn(console, "error").mockImplementation(() => {});
    await runExporter(id, "png");
    expect(document.querySelectorAll(".rde-toast")).toHaveLength(2);
  });

  it("a failure that is not an API error is also logged", async () => {
    mockFetch({ [EXPORT]: () => apiErrorResponse(500, "internal") });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = addView(addFieldToSpec(emptyViewSpec(), "vesc1_current.data"));
    // an API error is the server's: a toast is enough
    await runExporter(id, "csv");
    expect(logged).not.toHaveBeenCalled();
    // a view without an image handle is a bug: keep its stack
    await runExporter(id, "png");
    expect(document.querySelectorAll(".rde-toast")).toHaveLength(2);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0]?.[0]).toBeInstanceOf(Error);
  });

  it("the data export leaves out hidden event lanes", async () => {
    const { calls } = mockFetch({ [EXPORT]: () => new Response("lane\n") });
    let spec = emptyViewSpec("events");
    spec = addFieldToSpec(spec, "autonomy_manager_state.state", "y");
    spec = addFieldToSpec(spec, "errors_counter.data", "y");
    const id = addView({ ...spec, style: { hidden: ["errors_counter.data"] } });
    await runExporter(id, "csv");
    const view = (calls[0]?.body as ExportRequest).request.view;
    expect(view.encodings.y.map((e) => e.field)).toEqual(["autonomy_manager_state.state"]);
  });

  it("refuses to export a view that shows nothing", async () => {
    const { calls } = mockFetch({});
    const spec = addFieldToSpec(emptyViewSpec("events"), "autonomy_manager_state.state", "y");
    const id = addView({ ...spec, style: { hidden: ["autonomy_manager_state.state"] } });
    await runExporter(id, "csv");
    expect(calls).toHaveLength(0);
    expect(document.querySelector(".rde-toasts")?.textContent).toContain("Nothing to export");
  });

  it("forgets what a removed view reported", () => {
    const id = addView(emptyViewSpec());
    reportViewWidth(id, 640);
    reportFailedConditions(id, ["c1"]);
    expect(viewWidth(id)).toBe(640);
    useWorkspaceStore.getState().removeView(id);
    expect(viewWidth(id)).toBe(DEFAULT_VIEW_WIDTH);
    expect(failedConditions(id)).toEqual([]);
  });
});
