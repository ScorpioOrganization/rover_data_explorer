import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { useEscapeLayer } from "./escapeStack";

function Layer(p: { name: string; onClose(): void; children?: React.ReactNode }) {
  useEscapeLayer(true, p.onClose);
  return <div data-testid={p.name}>{p.children}</div>;
}

function DialogWithPopover(p: { closeDialog(): void; closePopover(): void }) {
  const [popover, setPopover] = useState(false);
  return (
    <Layer name="dialog" onClose={p.closeDialog}>
      <button onClick={() => setPopover(true)}>open</button>
      {popover && (
        <Layer
          name="popover"
          onClose={() => {
            p.closePopover();
            setPopover(false);
          }}
        />
      )}
    </Layer>
  );
}

describe("escapeStack", () => {
  it("closes the innermost layer first", () => {
    const closeDialog = vi.fn();
    const closePopover = vi.fn();
    render(<DialogWithPopover closeDialog={closeDialog} closePopover={closePopover} />);
    fireEvent.click(screen.getByText("open"));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(closePopover).toHaveBeenCalledTimes(1);
    expect(closeDialog).not.toHaveBeenCalled();
    expect(screen.queryByTestId("popover")).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(closeDialog).toHaveBeenCalledTimes(1);
    expect(closePopover).toHaveBeenCalledTimes(1);
  });

  it("closes the child first when parent and child open in the same render", () => {
    const outer = vi.fn();
    const inner = vi.fn();
    render(
      <Layer name="outer" onClose={outer}>
        <Layer name="inner" onClose={inner} />
      </Layer>,
    );
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it("leaves Escape to a search that clears its text first", () => {
    const close = vi.fn();
    const seen = vi.fn();
    render(
      <Layer name="dialog" onClose={close}>
        <input data-escape-clears data-testid="search" defaultValue="vesc" onKeyDown={seen} />
      </Layer>,
    );
    const search = screen.getByTestId<HTMLInputElement>("search");
    fireEvent.keyDown(search, { key: "Escape" });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    search.value = "";
    fireEvent.keyDown(search, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("does nothing for inactive layers", () => {
    const close = vi.fn();
    function Inactive() {
      useEscapeLayer(false, close);
      return null;
    }
    render(<Inactive />);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
  });
});
