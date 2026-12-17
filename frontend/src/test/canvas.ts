// A canvas for charts in jsdom, which has none. Undo with vi.restoreAllMocks().
import { vi } from "vitest";

/** A 2d context whose methods do nothing. */
function fakeContext(): CanvasRenderingContext2D {
  const target: Record<string, unknown> = {};
  return new Proxy(target, {
    get(t, prop: string) {
      if (prop === "measureText") return (s: string) => ({ width: s.length * 6 });
      if (prop === "canvas") return document.createElement("canvas");
      if (prop.endsWith("Gradient")) return () => ({ addColorStop: () => undefined });
      if (prop in t) return t[prop];
      return () => undefined;
    },
    set(t, prop: string, value) {
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

/** Gives every element the size and every canvas a context that draws nothing. */
export function mockCanvas(width: number, height: number): void {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(height);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
    fakeContext()) as unknown as HTMLCanvasElement["getContext"]);
}
