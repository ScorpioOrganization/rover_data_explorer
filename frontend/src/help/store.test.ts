import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasSeenTour, markTourSeen } from "./firstRun";
import { useHelpStore } from "./store";
import { TOUR_STEPS } from "./tourSteps";

const store = () => useHelpStore.getState();

beforeEach(() => {
  localStorage.clear();
  useHelpStore.setState({ sheetOpen: false, section: null, tourStep: null });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("TOUR_STEPS", () => {
  it("has the seven steps in order", () => {
    expect(TOUR_STEPS.map((s) => s.id)).toEqual([
      "sessions",
      "tree",
      "newview",
      "timeline",
      "conditions",
      "export",
      "templates",
    ]);
  });
});

describe("firstRun", () => {
  it("remembers that the tour was seen", () => {
    expect(hasSeenTour()).toBe(false);
    markTourSeen();
    expect(localStorage.getItem("rde.help.tourSeen")).toBe("1");
    expect(hasSeenTour()).toBe(true);
  });

  it("storage that throws does not crash, seen is kept until the page is loaded again", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
    });
    expect(hasSeenTour()).toBe(false);
    expect(() => markTourSeen()).not.toThrow();
    expect(hasSeenTour()).toBe(true);
    vi.unstubAllGlobals();
    markTourSeen(); // storage works again: the note in memory goes
    localStorage.clear();
    expect(hasSeenTour()).toBe(false);
  });
});

describe("useHelpStore", () => {
  it("opens the sheet at a section and forgets it on close", () => {
    store().openSheet("conditions");
    expect(store()).toMatchObject({ sheetOpen: true, section: "conditions" });
    store().closeSheet();
    expect(store()).toMatchObject({ sheetOpen: false, section: null });
    store().toggleSheet();
    expect(store()).toMatchObject({ sheetOpen: true, section: null });
    store().toggleSheet();
    expect(store().sheetOpen).toBe(false);
  });

  it("startTour closes the sheet and starts at the first step", () => {
    store().openSheet();
    store().startTour();
    expect(store()).toMatchObject({ sheetOpen: false, tourStep: 0 });
    expect(hasSeenTour()).toBe(false);
  });

  it("back stays on the first step, next on the last step ends the tour", () => {
    store().startTour();
    store().back();
    expect(store().tourStep).toBe(0);
    for (let i = 1; i < TOUR_STEPS.length; i++) store().next();
    expect(store().tourStep).toBe(TOUR_STEPS.length - 1);
    store().back();
    expect(store().tourStep).toBe(TOUR_STEPS.length - 2);
    store().next();
    store().next();
    expect(store().tourStep).toBeNull();
    expect(hasSeenTour()).toBe(true);
  });

  it("next and back do nothing without a running tour", () => {
    store().next();
    store().back();
    expect(store().tourStep).toBeNull();
    expect(hasSeenTour()).toBe(false);
  });
});
