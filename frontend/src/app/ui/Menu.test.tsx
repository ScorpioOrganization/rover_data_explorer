import { fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Menu, type MenuItem } from "./Menu";

function Harness(p: { items: MenuItem[] }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(true);
  return (
    <>
      <button ref={anchor}>anchor</button>
      <Menu items={p.items} open={open} onClose={() => setOpen(false)} anchorRef={anchor} />
    </>
  );
}

describe("Menu", () => {
  it("the first item can take the focus when the menu opens", () => {
    // a browser ignores focus() on a hidden element, jsdom does not
    const seen: string[] = [];
    const spy = vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
      this: HTMLElement,
    ) {
      seen.push(`${this.textContent} ${getComputedStyle(this).visibility}`);
    });
    render(<Harness items={[{ id: "a", label: "Alpha", run: vi.fn() }]} />);
    spy.mockRestore();
    expect(seen).toEqual(["Alpha visible"]);
  });

  it("runs an item, closes, and moves focus with the arrow keys", () => {
    const a = vi.fn();
    const b = vi.fn();
    render(
      <Harness
        items={[
          { id: "a", label: "Alpha", icon: "add", run: a },
          { id: "b", label: "Beta", run: b },
        ]}
      />,
    );
    const menu = screen.getByRole("menu");
    const [alpha, beta] = screen.getAllByRole("menuitem");
    expect(alpha).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(beta).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(alpha).toHaveFocus();
    fireEvent.click(beta as HTMLElement);
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes on Escape", () => {
    render(<Harness items={[{ id: "a", label: "Alpha", run: () => {} }]} />);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
