import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SHORTCUTS } from "../app/keyboard";
import { comboText } from "../app/shell/HelpMenu";
import i18n from "../i18n";
import { HelpSheet } from "./HelpSheet";
import { HELP_SECTIONS, sectionKeys } from "./sections";
import { useHelpStore } from "./store";

const t = (key: string) => i18n.t(key);

beforeEach(() => {
  localStorage.clear();
  useHelpStore.setState({ sheetOpen: false, section: null, tourStep: null });
});

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

const open = (section?: Parameters<ReturnType<typeof useHelpStore.getState>["openSheet"]>[0]) =>
  act(() => useHelpStore.getState().openSheet(section));

const region = (id: (typeof HELP_SECTIONS)[number]) =>
  screen.getByRole("region", { name: t(sectionKeys(id).title) });

describe("HelpSheet", () => {
  it("is closed until opened and closes with Escape", () => {
    render(<HelpSheet />);
    expect(screen.queryByRole("dialog")).toBeNull();
    open();
    expect(screen.getByRole("dialog", { name: t("help.sheet.title") })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("has the seven sections in order", () => {
    render(<HelpSheet />);
    open();
    expect(HELP_SECTIONS).toEqual([
      "getting_started",
      "building_view",
      "time_alignment",
      "conditions",
      "exporting",
      "shortcuts",
      "about_data",
    ]);
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(
      HELP_SECTIONS.map((id) => t(sectionKeys(id).title)),
    );
  });

  it("about the data mentions receive time resolution and precision", () => {
    render(<HelpSheet />);
    open();
    const about = region("about_data");
    for (const fact of ["100 ms", "0.1 s", "header stamp", "6 decimals", "0.000001", "v1"]) {
      expect(about).toHaveTextContent(fact);
    }
  });

  it("time and alignment explains the methods and the tolerance", () => {
    render(<HelpSheet />);
    open();
    const time = region("time_alignment");
    for (const word of ["base topic", "Previous", "Nearest", "Linear", "tolerance"]) {
      expect(time).toHaveTextContent(word);
    }
  });

  it("lists keyboard shortcuts from SHORTCUTS", () => {
    render(<HelpSheet />);
    open();
    const rows = within(region("shortcuts")).getAllByRole("row").slice(1); // without the head
    expect(rows.map((r) => r.textContent)).toEqual(
      SHORTCUTS.map((s) => `${comboText(s.combo, t)}${t(s.label)}`),
    );
  });

  it("scrolls to the section it was opened at", () => {
    const scrolled: Element[] = [];
    // jsdom has no scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    render(<HelpSheet />);
    open("exporting");
    expect(scrolled).toEqual([region("exporting")]);
    open("conditions");
    expect(scrolled.at(-1)).toBe(region("conditions"));
    // asked again after the reader scrolled away
    open("conditions");
    expect(scrolled).toHaveLength(3);
  });

  it("opens at a section where scrolling is not available", () => {
    render(<HelpSheet />);
    expect(() => open("exporting")).not.toThrow();
    expect(region("exporting")).toBeInTheDocument();
  });

  it("starts the tour in the open session", () => {
    window.location.hash = "#/session/a";
    render(<HelpSheet />);
    open();
    fireEvent.click(screen.getByRole("button", { name: t("help.sheet.startTour") }));
    expect(useHelpStore.getState()).toMatchObject({ sheetOpen: false, tourStep: 0 });
  });
});
