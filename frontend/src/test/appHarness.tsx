// The whole app (Shell with the registered features) against a stubbed server, for the tests of
// the wiring. Import "app/plugins" in the test for the registrations.
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { vi } from "vitest";
import { Shell } from "../app/shell/Shell";
import { useSessionStore } from "../app/stores/sessionStore";
import { useTimeStore } from "../app/stores/timeStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import { useBuilderDialogs } from "../builder/dialogs";
import { bindResult, boundView, template, unbound } from "../builder/templates/fixtures";
import { createQueryClient } from "../data/queryClient";
import { useHelpStore } from "../help/store";
import type { CacheStatus } from "../model/generated/CacheStatus";
import type { ViewKind } from "../model/generated/ViewKind";
import { TEST_SCHEMA } from "../views/common2d/testSchema";
import { allViewTypes } from "../views/registry";
import { FakeSocket } from "./fakeSocket";
import { apiErrorResponse, mockFetch, type FetchCall } from "./fetchMock";
import { summary } from "./fixtures/sessions";

/** The sample session of the stubbed server, and a recorded one. */
export const SAMPLE = "sample_drive-00000000000a";
export const OTHER = "drive_shell-00000000000b";

let release: (() => void) | null = null;
let held: Promise<void> | null = null;

/** What the stubbed server answers and what it was asked. */
export const server = {
  /** Whether the session list has the sample. */
  sample: true,
  sampleStatus: { type: "ingested" } as CacheStatus,
  /** The session list answers 404 (an error that is not retried by react-query). */
  listFails: false,
  /** Keys of the ingest requests. */
  ingests: [] as string[],
  /** Paths of the template bind requests. */
  binds: [] as string[],
  /** The saved workspace answers 500 (a damaged file). */
  workspaceFails: false,
  /** Keeps the answer to "load the saved workspace" back until releaseWorkspace(). */
  holdWorkspace() {
    held = new Promise((r) => (release = r));
  },
  releaseWorkspace() {
    release?.();
  },
};

const RADIO = bindResult({
  views: [boundView("v_heat"), boundView("v_ping")],
  rows: [["v_heat", "v_ping"]],
  skipped_views: [{ view_id: "v_hist", title: "Signal", reason: unbound("pose") }],
});

const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
  help: useHelpStore.getState(),
};

class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function sessionRoutes(key: string) {
  const base = `/api/v1/sessions/${key}`;
  return {
    [`GET ${base}/schema`]: () => Response.json({ ...TEST_SCHEMA, session_key: key }),
    [`GET ${base}/workspaces/default`]: async () => {
      await held;
      if (server.workspaceFails) return apiErrorResponse(500, "internal");
      return new Response(null, { status: 204 });
    },
    [`PUT ${base}/workspaces/default`]: (c: FetchCall) => Response.json(c.body),
    [`POST ${base}/ingest`]: () => {
      server.ingests.push(key);
      return Response.json({}, { status: 202 });
    },
    [`POST ${base}/templates/radio_coverage/bind`]: (c: FetchCall) => {
      server.binds.push(c.path);
      return Response.json(RADIO);
    },
  };
}

/** A fresh app state and server; call it before each test. */
export function resetApp(): void {
  held = null;
  release = null;
  Object.assign(server, {
    sample: true,
    sampleStatus: { type: "ingested" },
    listFails: false,
    ingests: [],
    binds: [],
    workspaceFails: false,
  });
  localStorage.clear();
  document.querySelector(".rde-toasts")?.remove();
  vi.stubGlobal("ResizeObserver", NoResizeObserver);
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  useHelpStore.setState(initial.help, true);
  window.location.hash = "#/sessions";
  FakeSocket.install();
  mockFetch({
    "GET /api/v1/health": () => Response.json({ status: "ok", version: "0.2.0", data_dir: "/d" }),
    "GET /api/v1/sessions": () =>
      server.listFails
        ? apiErrorResponse(404, "not_found")
        : Response.json([
            summary({ key: OTHER, name: "drive_shell" }),
            ...(server.sample
              ? [
                  summary({
                    key: SAMPLE,
                    name: "sample_drive",
                    status: server.sampleStatus,
                    is_sample: true,
                  }),
                ]
              : []),
          ]),
    "GET /api/v1/templates": () => Response.json([template("radio_coverage")]),
    ...sessionRoutes(OTHER),
    ...sessionRoutes(SAMPLE),
  });
}

function go(hash: string): void {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  if (document.querySelector(".rde-shell")) return;
  render(
    <QueryClientProvider client={createQueryClient()}>
      <Shell />
    </QueryClientProvider>,
  );
}

/** Shows the session picker with its list. */
export async function openPicker(): Promise<void> {
  go("#/sessions");
  await screen.findByText("drive_shell", { selector: "td" });
}

/**
 * Opens a session (the recorded one) and waits for its panels, and for its saved workspace unless
 * that is held back.
 */
export async function openWorkspace(key = OTHER): Promise<void> {
  go(`#/session/${key}`);
  await waitFor(() => {
    if (!document.querySelector(".rde-docking")) throw new Error("no workspace yet");
    if (!held && !useBuilderDialogs.getState().ready) throw new Error("not loaded yet");
  });
}

export const registeredKinds = (): ViewKind[] => allViewTypes().map((t) => t.kind);
