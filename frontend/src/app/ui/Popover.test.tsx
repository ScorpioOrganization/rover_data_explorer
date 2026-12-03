import { fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it } from "vitest";
import { Popover } from "./Popover";

function Harness() {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={anchor} onClick={() => setOpen((o) => !o)}>
        anchor
      </button>
      <p>outside</p>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchor} label="Pop">
        <p>content</p>
      </Popover>
    </>
  );
}

describe("Popover", () => {
  it("opens next to its anchor and closes on Escape", () => {
    render(<Harness />);
    expect(screen.queryByText("content")).toBeNull();
    fireEvent.click(screen.getByText("anchor"));
    expect(screen.getByRole("dialog", { name: "Pop" })).toHaveTextContent("content");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByText("content")).toBeNull();
  });

  it("closes on a click outside, not on a click inside", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText("anchor"));
    fireEvent.pointerDown(screen.getByText("content"));
    expect(screen.getByText("content")).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByText("outside"));
    expect(screen.queryByText("content")).toBeNull();
  });

  it("toggles from its anchor without reopening", () => {
    render(<Harness />);
    const anchor = screen.getByText("anchor");
    fireEvent.click(anchor);
    fireEvent.pointerDown(anchor);
    fireEvent.click(anchor);
    expect(screen.queryByText("content")).toBeNull();
  });
});
