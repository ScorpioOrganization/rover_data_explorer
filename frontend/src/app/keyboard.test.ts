import { fireEvent, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useShortcut } from "./keyboard";

describe("keyboard", () => {
  it("ignores shortcuts while typing in an input", () => {
    const handler = vi.fn();
    const allowed = vi.fn();
    renderHook(() => {
      useShortcut("Space", handler);
      useShortcut("ArrowLeft", allowed, { allowInInputs: true });
    });
    const input = document.createElement("input");
    document.body.appendChild(input);
    try {
      fireEvent.keyDown(input, { key: " ", code: "Space" });
      fireEvent.keyDown(input, { key: "ArrowLeft", code: "ArrowLeft" });
      expect(handler).not.toHaveBeenCalled();
      expect(allowed).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(document.body, { key: " ", code: "Space" });
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      input.remove();
    }
  });

  it("maps Mod+K to Ctrl+K and Cmd+K", () => {
    const handler = vi.fn();
    renderHook(() => useShortcut("Mod+K", handler));
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    expect(handler).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(document.body, { key: "k" });
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true, altKey: true });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("does nothing when disabled", () => {
    const handler = vi.fn();
    renderHook(() => useShortcut("ArrowRight", handler, { enabled: false }));
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(handler).not.toHaveBeenCalled();
  });
});
