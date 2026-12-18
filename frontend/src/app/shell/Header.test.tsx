import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../../data/queryClient";
import i18n from "../../i18n";
import { mockFetch } from "../../test/fetchMock";
import { testSchema } from "../../test/fixtures/schema";
import { summary } from "../../test/fixtures/sessions";
import { makeSchemaContext } from "../../model/schemaContext";
import { registerMenuItem } from "../menus";
import { formatDateTime } from "../../model/time";
import { useSessionStore } from "../stores/sessionStore";
import { useTimeStore } from "../stores/timeStore";
import { SHORTCUTS } from "../keyboard";
import { useBuilderDialogs } from "../../builder/dialogs";
import { Header } from "./Header";
import "./register";

const t = (key: string, opts: Record<string, unknown> = {}) => i18n.t(key, opts);
const KEY = testSchema.session_key;
const initialSession = useSessionStore.getState();
const initialTime = useTimeStore.getState();

beforeEach(() => {
  useSessionStore.setState(initialSession, true);
  useTimeStore.setState(initialTime, true);
  useTimeStore.getState().setUtc(false);
  useBuilderDialogs.setState({ ready: false });
  mockFetch({
    "GET /api/v1/health": () => Response.json({ status: "ok", version: "0.2.0", data_dir: "/d" }),
    "GET /api/v1/sessions": () =>
      Response.json([
        // rover local time in the name, an hour off the data (S4): the chip must not show it
        summary({ key: KEY, name: "drive_header", start_local: "2026-11-29T23:20:39" }),
      ]),
  });
});

/** Removes the menu items a test registered, so they do not leak into later tests. */
let unregister: (() => void)[] = [];
afterEach(() => {
  for (const u of unregister) u();
  unregister = [];
});

function renderHeader(onNavigate = vi.fn(), workspace = true) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <Header
        route={workspace ? { screen: "workspace", key: KEY } : { screen: "sessions" }}
        onNavigate={onNavigate}
      />
    </QueryClientProvider>,
  );
  return onNavigate;
}

describe("Header", () => {
  it("shows the app name and the open session, whose chip opens the picker", async () => {
    useSessionStore.setState({ key: KEY, schema: testSchema, ctx: makeSchemaContext(testSchema) });
    const onNavigate = renderHeader();
    expect(screen.getByRole("heading", { name: t("app.title") })).toBeInTheDocument();
    const chip = await screen.findByRole("button", { name: /drive_header/ });
    // the start is the schema's start_ns, local or UTC as the timeline switch says
    expect(chip).toHaveTextContent(formatDateTime(testSchema.start_ns, false));
    expect(chip).not.toHaveTextContent("23:20:39");
    act(() => useTimeStore.getState().setUtc(true));
    expect(chip).toHaveTextContent("2023-11-14 22:13:20");
    fireEvent.click(chip);
    expect(onNavigate).toHaveBeenCalledWith({ screen: "sessions" });
    fireEvent.click(screen.getByRole("button", { name: t("app.sessions") }));
    expect(onNavigate).toHaveBeenCalledTimes(2);
  });

  it("New view main part runs the first newView item", () => {
    const first = vi.fn();
    const second = vi.fn();
    act(() => {
      unregister.push(
        registerMenuItem("newView", { id: "second", label: "app.title", order: 20, run: second }),
        registerMenuItem("newView", { id: "first", label: "app.title", order: 10, run: first }),
      );
    });
    useBuilderDialogs.setState({ ready: true });
    renderHeader();
    fireEvent.click(screen.getByRole("button", { name: t("app.newView") }));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it("New view is disabled until the saved workspace has loaded", () => {
    const first = vi.fn();
    act(() => {
      unregister.push(
        registerMenuItem("newView", { id: "first", label: "app.title", order: 10, run: first }),
      );
    });
    useBuilderDialogs.setState({ ready: false });
    renderHeader();
    const main = screen.getByRole("button", { name: t("app.newView") });
    expect(main).toBeDisabled();
    fireEvent.click(main);
    expect(first).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: t("ui.more") }));
    expect(screen.getByRole("menuitem")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Loading the saved workspace...")).toBeInTheDocument();
  });

  it("registers no newView item of an earlier test", () => {
    renderHeader();
    fireEvent.click(screen.getByRole("button", { name: t("ui.more") }));
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("hides the workspace actions on the session picker", () => {
    renderHeader(vi.fn(), false);
    expect(screen.queryByRole("button", { name: t("app.newView") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("app.export") })).toBeNull();
    expect(screen.getByRole("button", { name: t("app.help.menu") })).toBeInTheDocument();
  });

  it("Help lists keyboard shortcuts", () => {
    renderHeader();
    fireEvent.click(screen.getByRole("button", { name: t("app.help.menu") }));
    fireEvent.click(screen.getByRole("menuitem", { name: t("app.help.shortcuts") }));
    const dialog = screen.getByRole("dialog", { name: t("app.help.shortcuts") });
    for (const s of SHORTCUTS) expect(dialog).toHaveTextContent(t(s.label));
    expect(dialog).toHaveTextContent("Alt+Up arrow");
    expect(dialog).toHaveTextContent("Alt+Down arrow");
  });

  it("About shows the server version", async () => {
    renderHeader();
    fireEvent.click(screen.getByRole("button", { name: t("app.help.menu") }));
    fireEvent.click(screen.getByRole("menuitem", { name: t("app.help.about") }));
    const dialog = screen.getByRole("dialog", { name: t("app.help.about") });
    expect(
      await within(dialog).findByText(t("app.serverVersion", { version: "0.2.0" })),
    ).toBeInTheDocument();
  });
});
