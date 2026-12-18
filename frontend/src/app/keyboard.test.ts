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

  it("does not fire a Space shortcut for Space on a focused control", () => {
    const handler = vi.fn();
    renderHook(() => useShortcut("Space", handler));
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const controls = [
      document.createElement("button"),
      document.createElement("input"),
      document.createElement("textarea"),
      document.createElement("select"),
      editable,
    ];
    for (const c of controls) document.body.appendChild(c);
    try {
      for (const c of controls) {
        fireEvent.keyDown(c, { key: " ", code: "Space" });
        fireEvent.keyDown(c, { key: "Enter", code: "Enter" });
      }
      expect(handler).not.toHaveBeenCalled();
      fireEvent.keyDown(document.body, { key: " ", code: "Space" });
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      for (const c of controls) c.remove();
    }
  });

  it("still fires a non-Space shortcut on a focused button", () => {
    const handler = vi.fn();
    renderHook(() => useShortcut("ArrowRight", handler));
    const button = document.createElement("button");
    document.body.appendChild(button);
    try {
      fireEvent.keyDown(button, { key: "ArrowRight", code: "ArrowRight" });
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      button.remove();
    }
  });
});

describe("keyboard layouts (M3.31)", () => {
  it("Mod+K fires with a Cyrillic layout (e.key a Cyrillic letter, e.code KeyK)", () => {
    const handler = vi.fn();
    renderHook(() => useShortcut("Mod+K", handler));
    fireEvent.keyDown(document.body, { key: "л", code: "KeyK", ctrlKey: true });
    expect(handler).toHaveBeenCalledTimes(1);
    // a Latin layout that puts another letter on that key keeps its letter (Dvorak: KeyK is "t")
    fireEvent.keyDown(document.body, { key: "t", code: "KeyK", ctrlKey: true });
    expect(handler).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { key: "k", code: "KeyV", ctrlKey: true });
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
