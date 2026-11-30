import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "theme.css"), "utf8");

function variable(name: string): string | undefined {
  return new RegExp(`${name}:\\s*([^;]+);`).exec(css)?.[1]?.trim();
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const [r, g, b] = channels as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("theme", () => {
  it("defines the interface colours exactly", () => {
    expect(variable("--rde-accent")).toBe("#cc6018");
    expect(variable("--rde-panel")).toBe("#444444");
    expect(variable("--rde-bg")).toBe("#2a2a2a");
    expect(variable("--rde-text")).toBe("#e6e6e6");
    expect(variable("--rde-border")).toBe("#5a5a5a");
    expect(variable("--rde-error")).toBe("#ff6b6b");
    expect(variable("--rde-warn")).toBe("#ffb84d");
    for (let i = 1; i <= 8; i++) {
      expect(variable(`--rde-c${i}`)).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(variable("--rde-font-mono")).toBeTruthy();
  });

  it("keeps categorical colours readable on the background", () => {
    const bg = variable("--rde-bg") as string;
    for (let i = 1; i <= 8; i++) {
      const colour = variable(`--rde-c${i}`) as string;
      expect(contrast(colour, bg), `--rde-c${i}`).toBeGreaterThanOrEqual(3);
    }
  });
});
