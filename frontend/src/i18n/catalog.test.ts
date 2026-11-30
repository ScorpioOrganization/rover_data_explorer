import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import en from "./en.json";

const srcDir = join(import.meta.dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    const isSource = /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name);
    return isSource ? [path] : [];
  });
}

function flatten(node: unknown, prefix = ""): string[] {
  if (typeof node === "string") return [prefix];
  return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
    flatten(v, prefix ? `${prefix}.${k}` : k),
  );
}

// Keys used as t("area.key") in non test source files.
function usedKeys(): Set<string> {
  const keys = new Set<string>();
  const call = /\bt\(\s*["'`]([A-Za-z][\w]*(?:\.[\w]+)+)["'`]/g;
  for (const file of sourceFiles(srcDir)) {
    for (const match of readFileSync(file, "utf8").matchAll(call)) {
      keys.add(match[1] as string);
    }
  }
  return keys;
}

describe("translation catalog", () => {
  it("has every key used with t() in src", () => {
    const catalog = new Set(flatten(en));
    const missing = [...usedKeys()].filter((k) => !catalog.has(k));
    expect(missing).toEqual([]);
  });

  it("has no unused keys", () => {
    const used = usedKeys();
    const unused = flatten(en).filter((k) => !used.has(k));
    expect(unused).toEqual([]);
  });
});
