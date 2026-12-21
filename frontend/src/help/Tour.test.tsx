import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "../app/ui";
import { useSessionStore } from "../app/stores/sessionStore";
import { DataTree } from "../datatree/DataTree";
import i18n from "../i18n";
import { makeSchemaContext } from "../model/schemaContext";
import { testSchema } from "../test/fixtures/schema";
import { hasSeenTour } from "./firstRun";
import { useHelpStore } from "./store";
import { Tour } from "./Tour";
import { TOUR_STEPS } from "./tourSteps";

const t = (key: string) => i18n.t(key);

/** Puts an element with data-tour=`name` on the page; jsdom has no layout, so the box is given. */
function addAnchor(name: string, box: { x: number; y: number; width: number; height: number }) {
  const el = document.createElement("div");
  el.dataset["tour"] = name;
  el.getBoundingClientRect = () => new DOMRect(box.x, box.y, box.width, box.height);
  document.body.append(el);
  return el;
}

const start = () => act(() => useHelpStore.getState().startTour());
const title = (i: number) => t(TOUR_STEPS[i]?.titleKey ?? "");

beforeEach(() => {
  localStorage.clear();
  useHelpStore.setState({ sheetOpen: false, section: null, tourStep: null });
});
afterEach(() => {
  document.querySelectorAll("[data-tour]").forEach((el) => el.remove());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Tour", () => {
  it("Escape in the data tree search clears it and the tour goes on", () => {
    const before = useSessionStore.getState();
    useSessionStore.setState({ schema: testSchema, ctx: makeSchemaContext(testSchema) });
    const { unmount } = render(
      <>
        <DataTree />
        <Tour />
      </>,
    );
    start();
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "vesc" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(useHelpStore.getState().tourStep).toBe(0);
    expect(hasSeenTour()).toBe(false);
    unmount(); // before afterEach takes the anchor of the tree off the page
    useSessionStore.setState(before, true);
  });

  it("draws nothing while no tour runs", () => {
    render(<Tour />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows step n of 7 next to its anchor", () => {
    addAnchor("sessions", { x: 100, y: 10, width: 80, height: 30 });
    render(<Tour />);
    start();
    const card = screen.getByRole("dialog", { name: title(0) });
    expect(card).toHaveTextContent("1 / 7");
    expect(card).toHaveTextContent(t(TOUR_STEPS[0]?.bodyKey ?? ""));
    expect(card).toHaveAttribute("data-placement", "anchor");
    // the ring stands 4 px out, the card 12 px below it
    expect(card).toHaveStyle({ left: "96px", top: "56px" });
    expect(screen.getByTestId("tour-ring")).toHaveStyle({
      left: "96px",
      top: "6px",
      width: "88px",
      height: "38px",
    });
  });

  it("centers the card when the anchor is missing", () => {
    render(<Tour />);
    start();
    expect(screen.getByRole("dialog")).toHaveAttribute("data-placement", "center");
    expect(screen.queryByTestId("tour-ring")).toBeNull();
  });

  it("centers the card when the anchor is hidden", () => {
    addAnchor("sessions", { x: 0, y: 0, width: 0, height: 0 });
    render(<Tour />);
    start();
    expect(screen.getByRole("dialog")).toHaveAttribute("data-placement", "center");
  });

  it("follows an anchor that appears or moves while the step is shown", () => {
    vi.useFakeTimers();
    render(<Tour />);
    start();
    const el = addAnchor("sessions", { x: 100, y: 10, width: 80, height: 30 });
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByTestId("tour-ring")).toBeInTheDocument();
    const before = screen.getByTestId("tour-ring").style.left;
    el.getBoundingClientRect = () => new DOMRect(300, 10, 80, 30);
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByTestId("tour-ring").style.left).not.toBe(before);
  });

  it("goes through the steps with Next and Back; the last Next reads Done and ends", () => {
    render(<Tour />);
    start();
    expect(screen.getByRole("button", { name: t("help.tour.back") })).toBeDisabled();
    const next = () => fireEvent.click(screen.getByRole("button", { name: t("help.tour.next") }));
    next();
    expect(screen.getByRole("dialog", { name: title(1) })).toHaveTextContent("2 / 7");
    fireEvent.click(screen.getByRole("button", { name: t("help.tour.back") }));
    expect(screen.getByRole("dialog", { name: title(0) })).toBeInTheDocument();
    for (let i = 1; i < TOUR_STEPS.length; i++) next();
    expect(screen.queryByRole("button", { name: t("help.tour.next") })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("help.tour.done") }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hasSeenTour()).toBe(true);
  });

  it("Skip ends the tour and marks it seen", () => {
    render(<Tour />);
    start();
    fireEvent.click(screen.getByRole("button", { name: t("help.tour.skip") }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hasSeenTour()).toBe(true);
  });

  it("Esc ends the tour and marks it seen", () => {
    render(<Tour />);
    start();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hasSeenTour()).toBe(true);
  });

  it("moves focus to the card and gives it back at the end", () => {
    render(
      <>
        <button type="button">opener</button>
        <Tour />
      </>,
    );
    const opener = screen.getByRole("button", { name: "opener" });
    opener.focus();
    start();
    expect(screen.getByRole("dialog")).toHaveFocus();
    act(() => useHelpStore.getState().endTour());
    expect(opener).toHaveFocus();
  });

  it("makes room for a menu that the step tells to open", () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(350);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(170);
    addAnchor("sessions", { x: 100, y: 10, width: 80, height: 30 });
    render(<Tour />);
    start();
    const card = screen.getByRole("dialog");
    const menu = document.createElement("div");
    menu.className = "rde-popover";
    menu.getBoundingClientRect = () => new DOMRect(100, 44, 200, 90);
    document.body.append(menu);
    act(() => vi.advanceTimersByTime(250));
    // below the menu, which ends at 134
    expect(parseFloat(card.style.top)).toBeGreaterThanOrEqual(134);
    menu.remove();
    act(() => vi.advanceTimersByTime(250));
    expect(card).toHaveStyle({ top: "56px" });
    // a popover somewhere else does not move it
    menu.getBoundingClientRect = () => new DOMRect(700, 500, 200, 90);
    document.body.append(menu);
    act(() => vi.advanceTimersByTime(250));
    expect(card).toHaveStyle({ top: "56px" });
    menu.remove();
  });

  it("stops looking for its anchor when it ends", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    render(<Tour />);
    start();
    expect(vi.getTimerCount()).toBe(1);
    act(() => useHelpStore.getState().endTour());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("Esc closes an open dialog first, and works with blocked storage", () => {
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
    });
    function Page() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            opener
          </button>
          <Dialog open={open} onClose={() => setOpen(false)} title="Other">
            content
          </Dialog>
          <Tour />
        </>
      );
    }
    render(<Page />);
    start();
    fireEvent.click(screen.getByRole("button", { name: "opener" }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Other" })).toBeNull();
    expect(screen.getByRole("dialog", { name: title(0) })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
