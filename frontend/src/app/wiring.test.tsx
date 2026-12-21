import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import "./plugins";
import { useHelpStore } from "../help/store";
import { TOUR_STEPS } from "../help/tourSteps";
import { useBuilderDialogs } from "../builder/dialogs";
import { SAMPLE, openPicker, openWorkspace, resetApp, server } from "../test/appHarness";
import { SHORTCUTS } from "./keyboard";
import { useTimeStore } from "./stores/timeStore";
import { useWorkspaceStore } from "./stores/workspaceStore";

beforeEach(resetApp);

const viewCount = () => Object.keys(useWorkspaceStore.getState().views).length;
const press = (key: string, target: Element = document.body) => fireEvent.keyDown(target, { key });
/** Opens a header menu and returns its items. */
function menu(button: string): HTMLElement[] {
  // Only the header: "Help" is also the name of the "?" buttons of the panels.
  const header = within(document.querySelector<HTMLElement>(".rde-shell-header")!);
  fireEvent.click(header.getByRole("button", { name: button }));
  return within(screen.getByRole("menu")).getAllByRole("menuitem");
}
const item = (name: string) => screen.getByRole("menuitem", { name });

describe("wiring", () => {
  it("New view menu lists Empty view, Guided setup, From template once each", async () => {
    await openWorkspace();
    const items = menu("More options");
    expect(items.map((i) => i.textContent)).toEqual([
      "Empty view",
      "Guided setup",
      "From template",
    ]);
    for (const i of items) expect(i).not.toHaveAttribute("aria-disabled", "true");
  });

  it("New view menu opens guided setup", async () => {
    await openWorkspace();
    menu("More options");
    fireEvent.click(item("Guided setup"));
    expect(await screen.findByRole("dialog", { name: "Guided setup" })).toBeInTheDocument();
  });

  it("From template opens the template dialog", async () => {
    await openWorkspace();
    menu("More options");
    fireEvent.click(item("From template"));
    const dialog = await screen.findByRole("dialog", { name: "From template" });
    expect(await within(dialog).findByText("2 views")).toBeInTheDocument();
  });

  it("header Templates opens the template dialog and is disabled without a session", async () => {
    await openPicker();
    expect(menu("Templates").map((i) => i.getAttribute("aria-disabled"))).toEqual(["true"]);
    // Its name also tells why it is disabled.
    fireEvent.click(screen.getByRole("menuitem", { name: /^From template/ }));
    expect(screen.queryByRole("dialog", { name: "From template" })).toBeNull();
    press("Escape");

    await openWorkspace();
    menu("Templates");
    fireEvent.click(item("From template"));
    expect(await screen.findByRole("dialog", { name: "From template" })).toBeInTheDocument();
  });

  it("a dialog closes with its session", async () => {
    await openWorkspace();
    menu("Templates");
    fireEvent.click(item("From template"));
    await screen.findByRole("dialog", { name: "From template" });
    await openPicker();
    expect(screen.queryByRole("dialog", { name: "From template" })).toBeNull();
    await openWorkspace();
    expect(screen.queryByRole("dialog", { name: "From template" })).toBeNull();
  });

  it("Help menu has Help panel, Start the tour, Keyboard shortcuts, About in this order", async () => {
    await openWorkspace();
    expect(menu("Help").map((i) => i.textContent)).toEqual([
      "Help panel",
      "Start the tour",
      "Keyboard shortcuts",
      "About RDE",
    ]);
    fireEvent.click(item("Help panel"));
    expect(await screen.findByRole("dialog", { name: "Help" })).toBeInTheDocument();
  });

  it("Start the tour with an open session starts it there", async () => {
    await openWorkspace();
    menu("Help");
    fireEvent.click(item("Start the tour"));
    expect(await screen.findByRole("dialog", { name: "Open a session" })).toBeInTheDocument();
    expect(window.location.hash).toContain("#/session/");
  });

  it("? and N are listed in SHORTCUTS", () => {
    expect(SHORTCUTS.map((s) => s.combo)).toEqual(expect.arrayContaining(["N", "?"]));
  });

  it("N creates an empty view but not while typing in search", async () => {
    await openWorkspace();
    press("n", screen.getByRole("searchbox", { name: "Search topics and fields" }));
    expect(viewCount()).toBe(0);
    press("n");
    expect(viewCount()).toBe(1);
    expect(useWorkspaceStore.getState().selectedViewId).not.toBeNull();
  });

  it("a held key counts once", async () => {
    await openWorkspace();
    press("n");
    fireEvent.keyDown(document.body, { key: "n", repeat: true });
    expect(viewCount()).toBe(1);
    press("?");
    fireEvent.keyDown(document.body, { key: "?", repeat: true });
    expect(useHelpStore.getState().sheetOpen).toBe(true);
  });

  it("N and the dialogs wait for the saved workspace, which would replace the view", async () => {
    server.holdWorkspace();
    await openWorkspace();
    press("n");
    menu("Templates");
    fireEvent.click(screen.getByRole("menuitem", { name: /^From template/ }));
    expect(viewCount()).toBe(0);
    expect(screen.queryByRole("dialog", { name: "From template" })).toBeNull();
    server.releaseWorkspace();
    await waitFor(() => expect(useBuilderDialogs.getState().ready).toBe(true));
  });

  it("the help sheet lies over the tour but not over a dialog", async () => {
    await openWorkspace();
    press("?");
    const sheet = () => document.querySelector(".rde-help-sheet") as HTMLElement;
    expect(sheet()).not.toHaveClass("rde-help-sheet-touring");
    press("?");
    act(() => useHelpStore.getState().startTour());
    press("?");
    expect(sheet()).toHaveClass("rde-help-sheet-touring");
  });

  it("the tour button of the help sheet opens the sample from the picker", async () => {
    await openPicker();
    press("?");
    const sheet = await screen.findByRole("dialog", { name: "Help" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Start the tour" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/session/${SAMPLE}`));
    expect(useHelpStore.getState().tourStep).toBe(0);
  });

  it("N does nothing on the session picker and behind a dialog", async () => {
    await openPicker();
    press("n");
    expect(viewCount()).toBe(0);
    await openWorkspace();
    menu("Templates");
    fireEvent.click(item("From template"));
    press("n", await screen.findByRole("dialog", { name: "From template" }));
    press("?", screen.getByRole("dialog", { name: "From template" }));
    expect(viewCount()).toBe(0);
    expect(useHelpStore.getState().sheetOpen).toBe(false);
  });

  it("keys typed in an open popover are no shortcuts of the page", async () => {
    await openWorkspace();
    fireEvent.click(screen.getByRole("button", { name: "+ Condition" }));
    const form = screen.getByRole("dialog", { name: "New condition" });
    // the form is ready for typing, and its other parts take no shortcut either
    expect(within(form).getByRole("searchbox")).toHaveFocus();
    for (const target of [form, within(form).getByRole("button", { name: "Cancel" })]) {
      for (const key of ["n", " ", "ArrowLeft", "ArrowRight"]) press(key, target);
    }
    expect(viewCount()).toBe(0);
    expect(useTimeStore.getState().playing).toBe(false);
    expect(useTimeStore.getState().playheadNs).toBeNull();
    // the help sheet still opens
    press("?", form);
    expect(useHelpStore.getState().sheetOpen).toBe(true);
  });

  it("the field picker of a shelf opens with its search focused and stays while typing", async () => {
    await openWorkspace();
    press("n");
    fireEvent.click(await screen.findByRole("button", { name: "Add a field to X" }));
    const picker = screen.getByRole("dialog", { name: "Add a field to X" });
    expect(within(picker).getByRole("searchbox")).toHaveFocus();
    press("n", picker);
    expect(viewCount()).toBe(1);
    expect(picker).toBeInTheDocument();
  });

  it("Space and the arrows do not play or step behind a dialog", async () => {
    await openWorkspace();
    menu("Templates");
    fireEvent.click(item("From template"));
    const dialog = await screen.findByRole("dialog", { name: "From template" });
    for (const key of [" ", "ArrowRight"]) press(key, dialog);
    expect(useTimeStore.getState().playing).toBe(false);
    expect(useTimeStore.getState().playheadNs).toBeNull();
  });

  it("the header says that saving is off for as long as it is", async () => {
    server.workspaceFails = true;
    await openWorkspace();
    const header = within(screen.getByTestId("app-header"));
    expect(header.getByRole("status")).toHaveTextContent("Saving is off");
    press("n"); // the start panel, which says it too, goes away
    expect(header.getByRole("status")).toHaveTextContent("Saving is off");
    server.workspaceFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(header.getByRole("status")).toBeEmptyDOMElement());
  });

  it("? opens the help sheet, and closes it again", async () => {
    await openPicker();
    press("?");
    expect(await screen.findByRole("dialog", { name: "Help" })).toBeInTheDocument();
    press("?");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Help" })).toBeNull());
  });

  it("data-tour anchors exist once for all seven steps", async () => {
    await openWorkspace();
    expect(TOUR_STEPS).toHaveLength(7);
    for (const step of TOUR_STEPS) {
      const found = document.querySelectorAll(`[data-tour="${step.anchor}"]`);
      expect(found.length, step.anchor).toBe(1);
    }
    act(() => useHelpStore.getState().startTour());
    expect(await screen.findByText("1 / 7")).toBeInTheDocument();
  });
});
