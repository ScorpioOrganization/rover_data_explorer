import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../../data/queryClient";
import i18n from "../../i18n";
import type { SessionSummary } from "../../model/generated/SessionSummary";
import { FakeSocket, sendIngestEvent } from "../../test/fakeSocket";
import { apiErrorResponse, mockFetch, type FetchCall } from "../../test/fetchMock";
import { summary } from "../../test/fixtures/sessions";
import { forgetWorkspace } from "../persistence/useWorkspacePersistence";
import { useSessionStore } from "../stores/sessionStore";
import { SessionPicker } from "./SessionPicker";
import { useIngestFeed } from "./useSessions";

// the picker drops what the page keeps for a removed session (final review m1)
vi.mock("../persistence/useWorkspacePersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../persistence/useWorkspacePersistence")>()),
  forgetWorkspace: vi.fn(),
}));

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);
const initialSession = useSessionStore.getState();

beforeEach(() => {
  useSessionStore.setState(initialSession, true);
  FakeSocket.install();
  document.querySelector(".rde-toasts")?.remove();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Mocks health and the session list; `lists` are answered in turn, the last one repeats. */
function serve(lists: SessionSummary[][], extra: Record<string, (c: FetchCall) => Response> = {}) {
  let n = 0;
  return mockFetch({
    "GET /api/v1/health": () =>
      Response.json({ status: "ok", version: "0.2.0", data_dir: "/data/rover" }),
    "GET /api/v1/sessions": () => {
      const list = lists[Math.min(n, lists.length - 1)] ?? [];
      n += 1;
      return Response.json(list);
    },
    ...extra,
  });
}

function Feed() {
  useIngestFeed();
  return null;
}

function renderPicker(onOpen = vi.fn(), client = createQueryClient()) {
  render(
    <QueryClientProvider client={client}>
      <Feed />
      <SessionPicker onOpen={onOpen} />
    </QueryClientProvider>,
  );
  return { onOpen, client };
}

/** The table row of the session named `name`. */
async function row(name: string): Promise<HTMLElement> {
  const cell = await screen.findByText(name);
  const tr = cell.closest("tr");
  if (!tr) throw new Error(`no row for ${name}`);
  return tr;
}

const count = (calls: FetchCall[], method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path).length;

/**
 * Drops the events socket and runs its 1 s retry timer on fake timers: a new socket is created,
 * not open yet. Real timers are back afterwards for waitFor and react-query.
 */
function dropAndRetry(): void {
  const before = FakeSocket.instances.length;
  vi.useFakeTimers();
  try {
    act(() => FakeSocket.last().drop());
    act(() => vi.advanceTimersByTime(1000));
  } finally {
    vi.useRealTimers();
  }
  expect(FakeSocket.instances).toHaveLength(before + 1);
}

describe("SessionPicker", () => {
  it("lists sessions with status and filters by search", async () => {
    serve([
      [
        summary({ key: "a-1", name: "drive_a", relative_path: "drive_a" }),
        summary({
          key: "b-1",
          name: "Drive_B",
          relative_path: "Drive_B.tar.xz",
          kind: "tar_xz",
          status: { type: "not_ingested" },
          duration_s: null,
          topic_count: null,
          has_voxels: null,
          formats: [],
          contains_zst: null,
        }),
        summary({
          key: "c-1",
          name: "other",
          relative_path: "other",
          status: { type: "failed", code: "ingest_corrupt", reason: "header cut" },
        }),
        summary({ key: "d-1", name: "older", relative_path: "older", status: { type: "stale" } }),
      ],
    ]);
    renderPicker();

    expect(await screen.findByText("/data/rover", { exact: false })).toBeInTheDocument();
    const a = await row("drive_a");
    expect(within(a).getByText(t("sessions.status.ingested"))).toBeInTheDocument();
    expect(within(a).getByText("5.3 MiB")).toBeInTheDocument();
    expect(within(a).getByText("4:12")).toBeInTheDocument();
    expect(within(a).getByText(t("sessions.badge.folder"))).toBeInTheDocument();
    expect(within(a).getByText(t("sessions.badge.v3"))).toBeInTheDocument();
    expect(within(a).getByText(t("sessions.voxels.yes"))).toBeInTheDocument();
    expect(within(a).getByRole("button", { name: t("sessions.action.open") })).toBeInTheDocument();
    expect(within(a).queryByRole("button", { name: t("sessions.action.ingest") })).toBeNull();

    const b = await row("Drive_B");
    expect(within(b).getByText(t("sessions.status.not_ingested"))).toBeInTheDocument();
    expect(within(b).getByText(t("sessions.badge.tarxz"))).toBeInTheDocument();
    expect(within(b).getByText(t("sessions.voxels.unknown"))).toBeInTheDocument();
    expect(within(b).getByRole("button", { name: t("sessions.action.open") })).toBeInTheDocument();
    expect(
      within(b).getByRole("button", { name: t("sessions.action.ingest") }),
    ).toBeInTheDocument();
    expect(within(b).queryByRole("button", { name: t("sessions.action.remove") })).toBeNull();

    const c = await row("other");
    // the translated status is the message; the raw backend reason is only a muted diagnostic
    const failed = within(c).getByText(t("sessions.status.failed"));
    expect(failed).not.toHaveClass("rde-session-diagnostic");
    const message = within(c).getByText(t("errors.ingest_corrupt"));
    expect(message).not.toHaveClass("rde-session-diagnostic");
    const reason = within(c).getByText("header cut");
    expect(reason.tagName).toBe("SMALL");
    expect(reason).toHaveClass("rde-session-diagnostic");
    expect(reason).toHaveAttribute("title", "header cut");
    expect(within(c).queryByRole("button", { name: t("sessions.action.open") })).toBeNull();
    expect(
      within(c).getByRole("button", { name: t("sessions.action.ingest") }),
    ).toBeInTheDocument();
    expect(
      within(c).getByRole("button", { name: t("sessions.action.remove") }),
    ).toBeInTheDocument();

    const d = await row("older");
    expect(within(d).getByText(t("sessions.status.stale"))).toBeInTheDocument();

    fireEvent.change(screen.getByRole("searchbox", { name: t("sessions.search") }), {
      target: { value: "DRIVE" },
    });
    expect(screen.getByText("drive_a")).toBeInTheDocument();
    expect(screen.getByText("Drive_B")).toBeInTheDocument();
    expect(screen.queryByText("other")).toBeNull();
    expect(screen.queryByText("older")).toBeNull();
  });

  it("says the server is unreachable when the list cannot be loaded", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("network down"))),
    );
    const client = createQueryClient();
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
    renderPicker(vi.fn(), client);
    expect(await screen.findByText(t("app.serverUnreachable"))).toBeInTheDocument();
  });

  it("shows ingest progress from events", async () => {
    serve([[summary({ key: "a-1", name: "drive_a", status: { type: "ingesting", progress: 0 } })]]);
    renderPicker();
    const a = await row("drive_a");
    expect(within(a).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    sendIngestEvent("a-1", { type: "progress", fraction: 0.4 });
    expect(within(a).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "40");
  });

  it("archive ingest starts at 0 percent", async () => {
    serve([
      [
        summary({
          key: "b-1",
          name: "drive_b",
          kind: "tar_xz",
          contains_zst: null,
          status: { type: "not_ingested" },
        }),
      ],
    ]);
    renderPicker();
    const b = await row("drive_b");
    expect(within(b).queryByRole("progressbar")).toBeNull();
    sendIngestEvent("b-1", { type: "started", entries: 0 });
    const bar = within(b).getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "0");
    expect(b.textContent).not.toMatch(/NaN/);
  });

  it("Open on a not ingested session ingests, then opens", async () => {
    const notIngested = summary({ key: "a-1", name: "drive_a", status: { type: "not_ingested" } });
    const { calls } = serve([[notIngested], [{ ...notIngested, status: { type: "ingested" } }]], {
      "POST /api/v1/sessions/a-1/ingest": () => new Response(null, { status: 202 }),
    });
    const { onOpen } = renderPicker();
    const a = await row("drive_a");
    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.open") }));
    await waitFor(() => expect(count(calls, "POST", "/api/v1/sessions/a-1/ingest")).toBe(1));
    expect(onOpen).not.toHaveBeenCalled();

    sendIngestEvent("a-1", { type: "started", entries: 3 });
    sendIngestEvent("a-1", { type: "progress", fraction: 0.5 });
    expect(onOpen).not.toHaveBeenCalled();
    sendIngestEvent("a-1", { type: "finished", ok: true });
    await waitFor(() => expect(onOpen).toHaveBeenCalledExactlyOnceWith("a-1"));
  });

  /**
   * The browser smoke of 2026-12-08: the list fetch started after the POST is still running when
   * `finished` arrives and answers with the status of before the commit ("ingesting 99 %"). The
   * row and the open decision must use a list loaded after `finished`.
   */
  function serveSlowIngest(finalStatus: SessionSummary["status"]) {
    const notIngested = summary({ key: "a-1", name: "drive_a", status: { type: "not_ingested" } });
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    let n = 0;
    const { calls } = mockFetch({
      "GET /api/v1/health": () => Response.json({ status: "ok", version: "0.2.0", data_dir: "/d" }),
      "GET /api/v1/sessions": async () => {
        n += 1;
        if (n === 1) return Response.json([notIngested]);
        if (n === 2) {
          // answered before the commit, delivered after `finished`
          const snapshot = [{ ...notIngested, status: { type: "ingesting", progress: 0.99 } }];
          await held;
          return Response.json(snapshot);
        }
        return Response.json([{ ...notIngested, status: finalStatus }]);
      },
      "POST /api/v1/sessions/a-1/ingest": () => new Response(null, { status: 202 }),
    });
    return { calls, release };
  }

  /** The event sequence of one real ingest (smoke 2026-12-08), in its order. */
  function sendRealIngest(ok: boolean) {
    sendIngestEvent("a-1", { type: "started", entries: 3 });
    sendIngestEvent("a-1", { type: "progress", fraction: 0.05 });
    sendIngestEvent("a-1", { type: "progress", fraction: 0.99 });
    for (const entry of ["errors_counter", "joint_states", "robot_pose"]) {
      sendIngestEvent("a-1", { type: "entry_done", entry, records: 2 });
    }
    sendIngestEvent("a-1", { type: "progress", fraction: 1.0 });
    sendIngestEvent("a-1", { type: "finished", ok });
  }

  it("turns the row ingested with its actions when the list fetch was older than finished", async () => {
    const { calls, release } = serveSlowIngest({ type: "ingested" });
    renderPicker();
    const a = await row("drive_a");
    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.ingest") }));
    await waitFor(() => expect(count(calls, "GET", "/api/v1/sessions")).toBe(2));
    sendRealIngest(true);
    await act(async () => release());

    await waitFor(() =>
      expect(within(a).getByText(t("sessions.status.ingested"))).toBeInTheDocument(),
    );
    expect(within(a).queryByRole("progressbar")).toBeNull();
    expect(within(a).getByRole("button", { name: t("sessions.action.open") })).toBeEnabled();
    expect(within(a).getByRole("button", { name: t("sessions.action.remove") })).toBeEnabled();
  });

  it("keeps the newest list when two finished reloads answer out of order", async () => {
    const ingesting = { type: "ingesting" as const, progress: 0.99 };
    const a = summary({ key: "a-1", name: "drive_a", status: ingesting });
    const b = summary({ key: "b-1", name: "drive_b", status: ingesting });
    const ingested = { type: "ingested" as const };
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    let n = 0;
    const { calls } = mockFetch({
      "GET /api/v1/health": () => Response.json({ status: "ok", version: "0.2.0", data_dir: "/d" }),
      "GET /api/v1/sessions": async () => {
        n += 1;
        if (n === 1) return Response.json([a, b]);
        if (n === 2) {
          // the reload of a's finished: b is still ingesting, answered after the next reload
          const snapshot = [{ ...a, status: ingested }, b];
          await held;
          return Response.json(snapshot);
        }
        return Response.json([
          { ...a, status: ingested },
          { ...b, status: ingested },
        ]);
      },
    });
    renderPicker();
    const rowB = await row("drive_b");
    sendIngestEvent("a-1", { type: "finished", ok: true });
    await waitFor(() => expect(count(calls, "GET", "/api/v1/sessions")).toBe(2));
    sendIngestEvent("b-1", { type: "finished", ok: true });
    await waitFor(() => expect(count(calls, "GET", "/api/v1/sessions")).toBe(3));
    await waitFor(() =>
      expect(within(rowB).getByText(t("sessions.status.ingested"))).toBeInTheDocument(),
    );
    // the older answer lands last and must not put b back at "ingesting 99 %"
    await act(async () => release());
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(within(rowB).getByText(t("sessions.status.ingested"))).toBeInTheDocument();
    expect(within(rowB).getByRole("button", { name: t("sessions.action.open") })).toBeEnabled();
  });

  it("Open opens the workspace after finished ok when the list fetch was older", async () => {
    const { calls, release } = serveSlowIngest({ type: "ingested" });
    const { onOpen } = renderPicker();
    const a = await row("drive_a");
    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.open") }));
    await waitFor(() => expect(count(calls, "GET", "/api/v1/sessions")).toBe(2));
    sendRealIngest(true);
    await act(async () => release());
    await waitFor(() => expect(onOpen).toHaveBeenCalledExactlyOnceWith("a-1"));
  });

  it("shows the failed state after finished not ok when the list fetch was older", async () => {
    const { calls, release } = serveSlowIngest({
      type: "failed",
      code: "ingest_io",
      reason: "header cut",
    });
    const { onOpen } = renderPicker();
    const a = await row("drive_a");
    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.open") }));
    await waitFor(() => expect(count(calls, "GET", "/api/v1/sessions")).toBe(2));
    sendRealIngest(false);
    await act(async () => release());
    await waitFor(() =>
      expect(within(a).getByText(t("sessions.status.failed"))).toBeInTheDocument(),
    );
    expect(within(a).queryByRole("progressbar")).toBeNull();
    expect(within(a).getByRole("button", { name: t("sessions.action.ingest") })).toBeEnabled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("stays on the picker when the key changed during the ingest", async () => {
    const notIngested = summary({ key: "a-1", name: "drive_a", status: { type: "not_ingested" } });
    const changed = { ...notIngested, key: "a-2", status: { type: "ingested" as const } };
    const { calls } = serve([[notIngested], [changed]], {
      "POST /api/v1/sessions/a-1/ingest": () => new Response(null, { status: 202 }),
    });
    const { onOpen } = renderPicker();
    const a = await row("drive_a");
    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.open") }));
    await waitFor(() => expect(count(calls, "POST", "/api/v1/sessions/a-1/ingest")).toBe(1));
    sendIngestEvent("a-1", { type: "finished", ok: true });
    // the new row (another key) shows up as ingested, the picker does not open anything
    await waitFor(async () => {
      const r = await row("drive_a");
      expect(within(r).getByText(t("sessions.status.ingested"))).toBeInTheDocument();
    });
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("stays on the picker when the ingest fails", async () => {
    const notIngested = summary({ key: "a-1", name: "drive_a", status: { type: "not_ingested" } });
    const failed = {
      ...notIngested,
      status: { type: "failed" as const, code: "ingest_io", reason: "header cut" },
    };
    const { calls } = serve([[notIngested], [failed]], {
      "POST /api/v1/sessions/a-1/ingest": () => new Response(null, { status: 202 }),
    });
    const { onOpen } = renderPicker();
    const a = await row("drive_a");
    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.open") }));
    await waitFor(() => expect(count(calls, "POST", "/api/v1/sessions/a-1/ingest")).toBe(1));
    sendIngestEvent("a-1", { type: "finished", ok: false });
    await waitFor(() =>
      expect(within(a).getByText(t("sessions.status.failed"))).toBeInTheDocument(),
    );
    expect(within(a).getByText(t("errors.ingest_io"))).toBeInTheDocument();
    expect(within(a).getByText("header cut")).toHaveClass("rde-session-diagnostic");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("shows the failed status line without a reason", async () => {
    serve([
      [
        summary({
          key: "a-1",
          name: "drive_a",
          status: { type: "failed", code: "no_such_code", reason: "" },
        }),
      ],
    ]);
    renderPicker();
    const a = await row("drive_a");
    expect(within(a).getByText(t("sessions.status.failed"))).toBeInTheDocument();
    // an unknown code shows the generic error text
    expect(within(a).getByText(t("errors.unknown"))).toBeInTheDocument();
    expect(a.querySelector(".rde-session-diagnostic")).toBeNull();
  });

  it("asks before removing from cache and calls the endpoint", async () => {
    const { calls } = serve([[summary({ key: "a-1", name: "drive_a" })]], {
      "DELETE /api/v1/sessions/a-1/cache": () => new Response(null, { status: 204 }),
    });
    renderPicker();
    const a = await row("drive_a");
    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.remove") }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(t("sessions.remove.body", { name: "drive_a" }));
    // cancel first: nothing is deleted
    fireEvent.click(within(dialog).getByRole("button", { name: t("sessions.remove.cancel") }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(count(calls, "DELETE", "/api/v1/sessions/a-1/cache")).toBe(0);

    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.remove") }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: t("sessions.remove.confirm"),
      }),
    );
    await waitFor(() => expect(count(calls, "DELETE", "/api/v1/sessions/a-1/cache")).toBe(1));
    await waitFor(() => expect(count(calls, "GET", "/api/v1/sessions")).toBe(2));
    expect(screen.queryByRole("dialog")).toBeNull();
    // its pending close-save and saved revision are forgotten too
    expect(vi.mocked(forgetWorkspace)).toHaveBeenCalledWith("a-1");
  });

  it("expands warnings", async () => {
    serve([
      [
        summary({
          key: "a-1",
          name: "drive_a",
          warnings: [
            { code: "cut_tail", count: 2, detail: "" },
            { code: "leftover_directory", count: 1, detail: "drive_a" },
          ],
        }),
      ],
    ]);
    renderPicker();
    const a = await row("drive_a");
    const text = t("sessions.warning.cut_tail", { count: 2, detail: "" });
    expect(text).toMatch(/2/);
    expect(screen.queryByText(text)).toBeNull();
    const toggle = within(a).getByRole("button", { name: t("sessions.warnings", { count: 2 }) });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(text)).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.queryByText(text)).toBeNull();
  });

  /**
   * A server whose ingest runs while the page's events socket is still connecting (seen in Firefox,
   * where the first open can take 200 ms and more): the list asked after the POST says "ingesting
   * 0 %", the job ends, and only then the socket opens. No event of the job arrives.
   */
  function serveIngestBeforeOpen() {
    const s = summary({ key: "a-1", name: "drive_a", status: { type: "not_ingested" } });
    const now = { status: s.status };
    const { calls } = serve([], {
      "GET /api/v1/sessions": () => Response.json([{ ...s, status: now.status }]),
      "POST /api/v1/sessions/a-1/ingest": () => {
        now.status = { type: "ingesting", progress: 0 };
        return new Response(null, { status: 202 });
      },
    });
    return { calls, now };
  }

  it("turns the row ingested when the ingest ended before the socket first opened", async () => {
    const { now } = serveIngestBeforeOpen();
    renderPicker();
    const a = await row("drive_a");
    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.ingest") }));
    expect(await within(a).findByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    now.status = { type: "ingested" };
    act(() => FakeSocket.last().open());
    expect(await within(a).findByText(t("sessions.status.ingested"))).toBeInTheDocument();
    expect(within(a).queryByRole("progressbar")).toBeNull();
    expect(within(a).getByRole("button", { name: t("sessions.action.open") })).toBeEnabled();
  });

  it("Open opens the session when its ingest ended before the socket first opened", async () => {
    const { now } = serveIngestBeforeOpen();
    const { onOpen } = renderPicker();
    const a = await row("drive_a");
    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.open") }));
    await within(a).findByRole("progressbar");
    now.status = { type: "ingested" };
    act(() => FakeSocket.last().open());
    await waitFor(() => expect(onOpen).toHaveBeenCalledExactlyOnceWith("a-1"));
  });

  /** serveIngestBeforeOpen, with the answer to the POST kept back until `release`. */
  function serveHeldPost() {
    const s = summary({ key: "a-1", name: "drive_a", status: { type: "not_ingested" } });
    const now = { status: s.status };
    let release: (r: Response) => void = () => undefined;
    const answer = new Promise<Response>((r) => (release = r));
    const { calls } = serve([], {
      "GET /api/v1/sessions": () => Response.json([{ ...s, status: now.status }]),
      "POST /api/v1/sessions/a-1/ingest": () => answer as unknown as Response,
    });
    return { calls, now, release };
  }

  const settled = () => act(async () => new Promise((r) => setTimeout(r, 20)));

  it("Open waits for the ingest when the socket opens before the POST is answered", async () => {
    const { calls, now, release } = serveHeldPost();
    const { onOpen } = renderPicker();
    const a = await row("drive_a");
    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.open") }));
    await waitFor(() => expect(count(calls, "POST", "/api/v1/sessions/a-1/ingest")).toBe(1));
    // a list asked now says "not ingested": that is not the end of the job
    act(() => FakeSocket.last().open());
    await settled();
    now.status = { type: "ingesting", progress: 0 };
    await act(async () => release(new Response(null, { status: 202 })));
    await settled();
    expect(onOpen).not.toHaveBeenCalled();
    now.status = { type: "ingested" };
    sendIngestEvent("a-1", { type: "finished", ok: true });
    await waitFor(() => expect(onOpen).toHaveBeenCalledExactlyOnceWith("a-1"));
  });

  it("Open opens at once when the job ended before the socket opened and the POST was answered", async () => {
    const { calls, now, release } = serveHeldPost();
    const { onOpen } = renderPicker();
    const a = await row("drive_a");
    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.open") }));
    await waitFor(() => expect(count(calls, "POST", "/api/v1/sessions/a-1/ingest")).toBe(1));
    now.status = { type: "ingested" };
    act(() => FakeSocket.last().open());
    await settled();
    await act(async () => release(new Response(null, { status: 202 })));
    await waitFor(() => expect(onOpen).toHaveBeenCalledExactlyOnceWith("a-1"));
  });

  it("says nothing when the POST of Open fails after the picker was left", async () => {
    const { calls, release } = serveHeldPost();
    const client = createQueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <SessionPicker onOpen={vi.fn()} />
      </QueryClientProvider>,
    );
    const a = await row("drive_a");
    fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.open") }));
    await waitFor(() => expect(count(calls, "POST", "/api/v1/sessions/a-1/ingest")).toBe(1));
    view.unmount();
    release(apiErrorResponse(500, "internal"));
    await settled();
    expect(screen.queryByTestId("toast")).toBeNull();
  });

  describe("asks for the list again", () => {
    // setTimeout only, and moving with the clock: waitFor and react-query keep working
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    });
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

    /** A server that ingests a-1 on POST; the list fails with 404 (never retried) while `down`. */
    function serveFlaky() {
      const s = summary({ key: "a-1", name: "drive_a", status: { type: "not_ingested" } });
      const now = { status: s.status, down: false };
      const { calls } = serve([], {
        "GET /api/v1/sessions": () =>
          now.down
            ? apiErrorResponse(404, "not_found")
            : Response.json([{ ...s, status: now.status }]),
        "POST /api/v1/sessions/a-1/ingest": () => {
          now.status = { type: "ingesting", progress: 0 };
          return new Response(null, { status: 202 });
        },
      });
      return { calls, now };
    }
    const click = async (action: string) => {
      const a = await row("drive_a");
      fireEvent.click(within(a).getByRole("button", { name: t(action) }));
      await screen.findByRole("progressbar");
    };

    it("while a row is ingesting and the socket never opens", async () => {
      const { now } = serveFlaky();
      renderPicker();
      await click("sessions.action.ingest");
      now.status = { type: "ingested" };
      await pass(5000);
      expect(screen.getByText(t("sessions.status.ingested"))).toBeInTheDocument();
      expect(screen.queryByRole("progressbar")).toBeNull();
    });

    it("not while nothing is ingesting", async () => {
      const { calls } = serveFlaky();
      renderPicker();
      await row("drive_a");
      await pass(20_000);
      expect(count(calls, "GET", "/api/v1/sessions")).toBe(1);
    });

    it("not for ever for a job whose session is gone", async () => {
      const { calls } = serveFlaky();
      renderPicker();
      await row("drive_a");
      sendIngestEvent("gone-1", { type: "started", entries: 1 });
      await pass(5000);
      const asked = count(calls, "GET", "/api/v1/sessions");
      expect(asked).toBeGreaterThan(1);
      await pass(20_000);
      expect(count(calls, "GET", "/api/v1/sessions")).toBe(asked);
    });

    it("after the reload of the open failed", async () => {
      const { now } = serveFlaky();
      renderPicker();
      await row("drive_a");
      // ingested by someone else before the open: the row on screen says "not ingested"
      now.status = { type: "ingested" };
      now.down = true;
      act(() => FakeSocket.last().open());
      await pass(100);
      expect(screen.getByText(t("sessions.status.not_ingested"))).toBeInTheDocument();
      now.down = false;
      await pass(5000);
      expect(screen.getByText(t("sessions.status.ingested"))).toBeInTheDocument();
    });

    it("after the list asked after the POST failed", async () => {
      const { now } = serveFlaky();
      renderPicker();
      const a = await row("drive_a");
      now.down = true;
      fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.ingest") }));
      await pass(100);
      now.down = false;
      now.status = { type: "ingested" };
      await pass(5000);
      expect(screen.getByText(t("sessions.status.ingested"))).toBeInTheDocument();
      expect(screen.queryByTestId("toast")).toBeNull();
    });

    it("after a reconnect whose reload failed, and ends the progress of the lost job", async () => {
      const { now } = serveFlaky();
      renderPicker();
      await click("sessions.action.ingest");
      act(() => FakeSocket.last().open());
      await pass(100);
      sendIngestEvent("a-1", { type: "progress", fraction: 0.5 });
      act(() => FakeSocket.last().drop());
      now.down = true;
      now.status = { type: "ingested" };
      await pass(1000);
      act(() => FakeSocket.last().open());
      await pass(100);
      now.down = false;
      await pass(5000);
      expect(screen.getByText(t("sessions.status.ingested"))).toBeInTheDocument();
      expect(useSessionStore.getState().ingest["a-1"]?.finished).toBe(true);
    });

    it("for Open, when the socket never opens", async () => {
      const { now } = serveFlaky();
      const { onOpen } = renderPicker();
      await click("sessions.action.open");
      now.status = { type: "ingested" };
      await pass(5000);
      expect(onOpen).toHaveBeenCalledExactlyOnceWith("a-1");
    });

    it("for Open, when the list fails after finished, without a toast", async () => {
      const { now } = serveFlaky();
      const { onOpen } = renderPicker();
      await click("sessions.action.open");
      now.status = { type: "ingested" };
      now.down = true;
      sendIngestEvent("a-1", { type: "finished", ok: true });
      await pass(5000);
      expect(onOpen).not.toHaveBeenCalled();
      now.down = false;
      await pass(5000);
      expect(onOpen).toHaveBeenCalledExactlyOnceWith("a-1");
      expect(screen.queryByTestId("toast")).toBeNull();
    });

    it("for Open, when the list fails right after the POST, without a toast", async () => {
      const { now, calls, release } = serveHeldPost();
      let down = false;
      const real = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: string, init?: RequestInit) =>
        down && input.endsWith("/sessions")
          ? apiErrorResponse(404, "not_found")
          : real(input, init),
      );
      const { onOpen } = renderPicker();
      const a = await row("drive_a");
      fireEvent.click(within(a).getByRole("button", { name: t("sessions.action.open") }));
      await waitFor(() => expect(count(calls, "POST", "/api/v1/sessions/a-1/ingest")).toBe(1));
      act(() => FakeSocket.last().open());
      await pass(100);
      now.status = { type: "ingested" };
      down = true;
      await act(async () => release(new Response(null, { status: 202 })));
      await pass(100);
      down = false;
      await pass(5000);
      expect(onOpen).toHaveBeenCalledExactlyOnceWith("a-1");
      expect(screen.queryByTestId("toast")).toBeNull();
    });

    it("and keeps the error of the list on screen meanwhile", async () => {
      const { now } = serveFlaky();
      now.down = true;
      renderPicker();
      await pass(100);
      const texts = new Set<string | null | undefined>();
      for (let i = 0; i < 70; i++) {
        texts.add(document.querySelector(".rde-session-message")?.textContent);
        await pass(100);
      }
      expect(texts.size).toBe(1);
      expect([...texts][0]).not.toBe(t("sessions.loading"));
      now.down = false;
      await pass(5000);
      expect(screen.getByText("drive_a")).toBeInTheDocument();
    });
  });

  it("shows the list when the reload of the first open fails while the list loads", async () => {
    const held = new Promise<void>(() => undefined);
    let n = 0;
    serve([], {
      "GET /api/v1/sessions": async () => {
        n += 1;
        if (n === 1) await held; // cancelled by the open
        if (n === 2) return new Response(null, { status: 503 });
        return Response.json([summary({ key: "a-1", name: "drive_a" })]);
      },
    } as unknown as Record<string, (c: FetchCall) => Response>);
    renderPicker();
    await waitFor(() => expect(n).toBe(1));
    act(() => FakeSocket.last().open());
    expect(await row("drive_a")).toBeInTheDocument();
  });

  it("refreshes the list after the event socket reconnects", async () => {
    const ingesting = summary({
      key: "a-1",
      name: "drive_a",
      status: { type: "ingesting", progress: 0.2 },
    });
    const ingested = { ...ingesting, status: { type: "ingested" as const } };
    // the first load, the first open, the reconnect
    const { calls } = serve([[ingesting], [ingesting], [ingested]]);
    renderPicker();
    const a = await row("drive_a");
    act(() => FakeSocket.last().open());
    await waitFor(() => expect(count(calls, "GET", "/api/v1/sessions")).toBe(2));
    sendIngestEvent("a-1", { type: "progress", fraction: 0.5 });
    expect(within(a).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");

    // the finished event is lost while the socket is down
    dropAndRetry();
    expect(count(calls, "GET", "/api/v1/sessions")).toBe(2);
    act(() => FakeSocket.last().open());
    await waitFor(() => expect(count(calls, "GET", "/api/v1/sessions")).toBe(3));
    await waitFor(() =>
      expect(within(a).getByText(t("sessions.status.ingested"))).toBeInTheDocument(),
    );
    expect(within(a).queryByRole("progressbar")).toBeNull();
  });

  it("settles an ingest whose finished was lost while the workspace was shown", async () => {
    const ingesting = summary({
      key: "a-1",
      name: "drive_a",
      status: { type: "ingesting", progress: 0.2 },
    });
    const ingested = { ...ingesting, status: { type: "ingested" as const } };
    // the first load, the first open, the reconnect
    const { calls } = serve([[ingesting], [ingesting], [ingested]]);
    const client = createQueryClient();
    const screens = (picker: boolean) => (
      <QueryClientProvider client={client}>
        <Feed />
        {picker && <SessionPicker onOpen={vi.fn()} />}
      </QueryClientProvider>
    );
    const view = render(screens(true));
    const a = await row("drive_a");
    act(() => FakeSocket.last().open());
    await waitFor(() => expect(count(calls, "GET", "/api/v1/sessions")).toBe(2));
    sendIngestEvent("a-1", { type: "progress", fraction: 0.5 });
    expect(within(a).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");

    // the workspace is shown (picker unmounted); the finished event is lost while the socket is down
    view.rerender(screens(false));
    dropAndRetry();
    act(() => FakeSocket.last().open());
    await waitFor(() => expect(count(calls, "GET", "/api/v1/sessions")).toBe(3));
    await waitFor(() => expect(useSessionStore.getState().ingest["a-1"]?.finished).toBe(true));

    // back to the picker: the row is ingested with its actions, no frozen progress bar
    view.rerender(screens(true));
    const back = await row("drive_a");
    await waitFor(() =>
      expect(within(back).getByText(t("sessions.status.ingested"))).toBeInTheDocument(),
    );
    expect(within(back).queryByRole("progressbar")).toBeNull();
    expect(
      within(back).getByRole("button", { name: t("sessions.action.open") }),
    ).toBeInTheDocument();
    expect(
      within(back).getByRole("button", { name: t("sessions.action.remove") }),
    ).toBeInTheDocument();
  });

  it("a stale list answer does not mark a started ingest finished", async () => {
    const idle = summary({ key: "a-1", name: "drive_a", status: { type: "not_ingested" } });
    let answer: (r: Response) => void = () => {};
    let n = 0;
    const stub = serve([[idle]]);
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      n += url.endsWith("/api/v1/sessions") ? 1 : 0;
      if (url.endsWith("/api/v1/sessions") && n === 3) {
        return new Promise<Response>((done) => (answer = done));
      }
      return real(input, init);
    });
    renderPicker();
    await row("drive_a");
    act(() => FakeSocket.last().open());
    await waitFor(() => expect(n).toBe(2));
    sendIngestEvent("a-1", { type: "progress", fraction: 0.2 });
    dropAndRetry();
    act(() => FakeSocket.last().open());
    await waitFor(() => expect(n).toBe(3));
    // a new ingest starts while the list of the reconnect is on its way
    sendIngestEvent("a-1", { type: "started", entries: 1 });
    await act(async () => {
      answer(Response.json([idle]));
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(useSessionStore.getState().ingest["a-1"]?.finished).toBeUndefined();
    expect(stub.calls.length).toBeGreaterThan(0);
  });

  it("the start column is the rover's local time and says so", async () => {
    serve([[summary({ key: "a-1", name: "drive_a" })]]);
    renderPicker();
    await row("drive_a");
    const head = screen.getByRole("columnheader", { name: "Rover time" });
    expect(head.title).toContain("local time");
  });

  it("loads the list again when the picker is shown again", async () => {
    const { calls } = serve([[summary({ key: "a-1", name: "drive_a" })]]);
    const client = createQueryClient();
    const first = render(
      <QueryClientProvider client={client}>
        <SessionPicker onOpen={vi.fn()} />
      </QueryClientProvider>,
    );
    await row("drive_a");
    first.unmount();
    renderPicker(vi.fn(), client);
    await waitFor(() => expect(count(calls, "GET", "/api/v1/sessions")).toBe(2));
  });
});
