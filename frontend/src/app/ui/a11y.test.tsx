import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Dialog } from "./Dialog";
import { Select } from "./Select";
import { mountToasts, showToast } from "./Toast";
import { Tooltip } from "./Tooltip";

afterEach(() => {
  document.querySelector(".rde-toasts")?.remove();
});

describe("UI kit accessibility (M3.31)", () => {
  it("Tooltip points its trigger at the tooltip with aria-describedby", () => {
    render(
      <Tooltip text="More about it">
        <button type="button">Trigger</button>
      </Tooltip>,
    );
    const trigger = screen.getByRole("button", { name: "Trigger" });
    expect(trigger).not.toHaveAttribute("aria-describedby");
    act(() => trigger.focus());
    const tip = screen.getByRole("tooltip");
    expect(trigger).toHaveAttribute("aria-describedby", tip.id);
    expect(trigger).toHaveAccessibleDescription("More about it");
  });

  it("Toast text appears inside a live region that existed before", () => {
    const region = mountToasts();
    expect(region).toBeEmptyDOMElement();
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(mountToasts()).toBe(region);
    showToast("Saved", "info");
    expect(region).toHaveTextContent("Saved");
    expect(document.querySelectorAll(".rde-toasts")).toHaveLength(1);
  });

  it("Dialog keeps Tab inside and returns focus on close", () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Opener
          </button>
          <Dialog
            open={open}
            onClose={() => setOpen(false)}
            title="Title"
            footer={
              <button type="button" onClick={() => setOpen(false)}>
                Done
              </button>
            }
          >
            <input aria-label="Name" />
          </Dialog>
        </>
      );
    }
    render(<Host />);
    const opener = screen.getByRole("button", { name: "Opener" });
    act(() => opener.focus());
    fireEvent.click(opener);
    const done = screen.getByRole("button", { name: "Done" });
    const dialog = screen.getByRole("dialog");
    const close = screen.getAllByRole("button").find((b) => dialog.contains(b))!;
    // Tab from the last control wraps to the first, Shift+Tab from the first to the last
    act(() => done.focus());
    fireEvent.keyDown(done, { key: "Tab" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(done).toHaveFocus();
    fireEvent.click(done);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("Select takes aria-describedby", () => {
    render(
      <>
        <Select
          label="Mode"
          value="a"
          options={[{ value: "a", label: "A" }]}
          onChange={() => {}}
          describedBy="hint"
        />
        <p id="hint">Pick one</p>
      </>,
    );
    expect(screen.getByRole("combobox", { name: "Mode" })).toHaveAccessibleDescription("Pick one");
  });
});
