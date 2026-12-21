import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

/** The box of an element of `height` px at `top`. */
const box = (top: number, height: number) => new DOMRect(0, top, 100, height);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Popover", () => {
  it("stays inside the window when its content grows", () => {
    const grown: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          grown.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    let height = 100;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      return this.getAttribute("role") === "dialog" ? box(0, height) : box(400, 20);
    });
    vi.stubGlobal("innerHeight", 768);
    render(<Harness />);
    fireEvent.click(screen.getByText("anchor"));
    const pop = screen.getByRole("dialog", { name: "Pop" });
    expect(pop.style.top).toBe("424px"); // below the anchor
    height = 600; // fits neither below nor above the anchor
    act(() => grown.forEach((cb) => cb()));
    expect(pop.style.top).toBe("164px"); // its end 4 px above the end of the window
    height = 300; // would fit below the anchor again: it stays where the user works in it
    act(() => grown.forEach((cb) => cb()));
    expect(pop.style.top).toBe("164px");
  });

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
