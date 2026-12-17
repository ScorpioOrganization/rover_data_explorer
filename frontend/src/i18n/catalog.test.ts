import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHORTCUTS } from "../app/keyboard";
import { HELP_TOPIC_IDS, helpKeys } from "../help/topics";
import { englishCatalog, mergeCatalog } from "./catalog";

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

// i18next plural forms (key_one, key_other) count as the key itself: t("area.key", { count }).
const PLURAL = /_(zero|one|two|few|many|other)$/;
function catalogKeys(): string[] {
  return [...new Set(flatten(englishCatalog()).map((k) => k.replace(PLURAL, "")))];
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

// Keys reached through a code or an id instead of a literal t() call: backend codes
// (sessions.warning.<code>, topics.note.<code>, errors.<code>), help topics (helpKeys) and the
// shortcut names (SHORTCUTS). "templates.": keys reached through the template files (title_key,
// description_key, label_key); the Rust test every_template_key_has_english_text checks them.
const CODE_PREFIXES = ["sessions.warning.", "topics.note.", "errors.", "templates."];

function indirectKeys(): Set<string> {
  const keys = new Set<string>();
  for (const id of HELP_TOPIC_IDS) {
    const { title, body } = helpKeys(id);
    keys.add(title).add(body);
  }
  for (const s of SHORTCUTS) keys.add(s.label);
  return keys;
}

// Codes of interfaces.md "rde-server" Errors (M1.15, M2.7) and QueryError::code().
const API_ERROR_CODES = [
  "not_found",
  "session_not_found",
  "not_ingested",
  "stale",
  "bad_request",
  "method_not_allowed",
  "forbidden_host",
  "internal",
  "ingesting",
  "workspace_not_found",
  "workspace_conflict",
  "template_not_found",
  "bad_workspace_name",
  "unsupported_version",
  "unknown_entry",
  "unknown_field",
  "unknown_enum_label",
  "bad_value",
  "no_stamp",
  "unsupported",
  "invalid_request",
  // CacheStatus::Failed codes of an ingest (IngestError::code)
  "ingest_corrupt",
  "ingest_io",
  "ingest_schema",
  "ingest_write",
  "ingest_cancelled",
  // set by the API client (src/data/api.ts) when the server cannot be reached
  "network",
];

describe("catalog", () => {
  it("merges area files under their file name", () => {
    const merged = mergeCatalog(
      { app: { title: "T" } },
      { ui: { ui: { close: "Close" } }, app: { app: { about: "About" } } },
    );
    expect(merged).toEqual({ app: { title: "T", about: "About" }, ui: { close: "Close" } });
    const real = englishCatalog() as { ui?: unknown; app?: { title?: unknown } };
    expect(real.ui).toBeTypeOf("object");
    expect(real.app?.title).toBe("Rover Data Explorer");
  });

  it("rejects a file whose top key is not its name", () => {
    expect(() => mergeCatalog({}, { ui: { other: { a: "A" } } })).toThrow(/ui/);
    expect(() => mergeCatalog({}, { ui: { ui: { a: "A" }, extra: { b: "B" } } })).toThrow(/ui/);
  });

  it("rejects a key defined twice", () => {
    expect(() => mergeCatalog({ app: { title: "T" } }, { app: { app: { title: "U" } } })).toThrow(
      /app\.title/,
    );
  });

  it("has a title and body for every HELP_TOPIC_IDS item", () => {
    const catalog = new Set(catalogKeys());
    for (const id of HELP_TOPIC_IDS) {
      const { title, body } = helpKeys(id);
      expect(catalog.has(title), title).toBe(true);
      expect(catalog.has(body), body).toBe(true);
    }
  });

  it("has an errors key for every API error code", () => {
    const catalog = new Set(catalogKeys());
    for (const code of [...API_ERROR_CODES, "unknown"]) {
      expect(catalog.has(`errors.${code}`), code).toBe(true);
    }
  });

  it("has every key used with t() in src", () => {
    const catalog = new Set(catalogKeys());
    const missing = [...usedKeys(), ...indirectKeys()].filter((k) => !catalog.has(k));
    expect(missing).toEqual([]);
  });

  it("has no unused keys", () => {
    const used = new Set([...usedKeys(), ...indirectKeys()]);
    const unused = catalogKeys().filter(
      (k) => !used.has(k) && !CODE_PREFIXES.some((p) => k.startsWith(p)),
    );
    expect(unused).toEqual([]);
  });
});
