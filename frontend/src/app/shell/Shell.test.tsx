import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { createQueryClient } from "../../data/queryClient";
import i18n from "../../i18n";
import { FakeSocket } from "../../test/fakeSocket";
import { mockFetch } from "../../test/fetchMock";
import { testSchema } from "../../test/fixtures/schema";
import { summary } from "../../test/fixtures/sessions";
import { useSessionStore } from "../stores/sessionStore";
import { useTimeStore } from "../stores/timeStore";
import { Shell } from "./Shell";

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);
const KEY = testSchema.session_key;
const initial = { session: useSessionStore.getState(), time: useTimeStore.getState() };

beforeEach(() => {
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  FakeSocket.install();
  mockFetch({
    "GET /api/v1/health": () => Response.json({ status: "ok", version: "0.2.0", data_dir: "/d" }),
    "GET /api/v1/sessions": () => Response.json([summary({ key: KEY, name: "drive_shell" })]),
    [`GET /api/v1/sessions/${KEY}/schema`]: () => Response.json(testSchema),
  });
});

function renderShell() {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <Shell />
    </QueryClientProvider>,
  );
}

describe("Shell", () => {
  it("opens a session from the picker and goes back with Sessions", async () => {
    window.location.hash = "#/sessions";
    renderShell();
    const cell = await screen.findByText("drive_shell");
    const tr = cell.closest("tr") as HTMLElement;
    fireEvent.click(within(tr).getByRole("button", { name: t("sessions.action.open") }));

    await waitFor(() => expect(window.location.hash).toBe(`#/session/${KEY}`));
    await waitFor(() => expect(useSessionStore.getState().schema).toEqual(testSchema));
    expect(screen.queryByRole("searchbox", { name: t("sessions.search") })).toBeNull();
    expect(await screen.findByRole("button", { name: /drive_shell/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: t("app.sessions") }));
    await waitFor(() => expect(window.location.hash).toBe("#/sessions"));
    expect(
      await screen.findByRole("searchbox", { name: t("sessions.search") }),
    ).toBeInTheDocument();
  });

  it("follows the location hash", async () => {
    window.location.hash = "";
    renderShell();
    expect(
      await screen.findByRole("searchbox", { name: t("sessions.search") }),
    ).toBeInTheDocument();
    act(() => {
      window.location.hash = `#/session/${KEY}`;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(useSessionStore.getState().key).toBe(KEY));
    expect(screen.queryByRole("searchbox", { name: t("sessions.search") })).toBeNull();
  });
});
