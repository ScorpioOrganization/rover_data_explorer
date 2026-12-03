import en from "./en.json";

type Tree = Record<string, unknown>;

function isTree(v: unknown): v is Tree {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Deep merges `add` into `into`; a leaf defined on both sides (or a leaf against a subtree) throws.
function mergeInto(into: Tree, add: Tree, path: string, source: string): void {
  for (const [key, value] of Object.entries(add)) {
    const full = path ? `${path}.${key}` : key;
    const existing = into[key];
    if (existing === undefined) {
      if (isTree(value)) {
        const copy: Tree = {};
        mergeInto(copy, value, full, source);
        into[key] = copy;
      } else {
        into[key] = value;
      }
    } else if (isTree(existing) && isTree(value)) {
      mergeInto(existing, value, full, source);
    } else {
      throw new Error(`translation key ${full} is defined twice (again in ${source})`);
    }
  }
}

/**
 * Merges the base catalog with area catalogs. `areas` maps an area name (the file name of
 * `en/<area>.json`) to the file's content, whose single top key must be that name.
 */
export function mergeCatalog(base: Tree, areas: Record<string, Tree>): Tree {
  const merged: Tree = {};
  mergeInto(merged, base, "", "en.json");
  for (const [area, content] of Object.entries(areas)) {
    const keys = Object.keys(content);
    if (keys.length !== 1 || keys[0] !== area) {
      throw new Error(`en/${area}.json must have the single top key "${area}", has ${keys}`);
    }
    mergeInto(merged, content, "", `en/${area}.json`);
  }
  return merged;
}

const areaFiles = import.meta.glob<Tree>("./en/*.json", { eager: true, import: "default" });

/** en.json deep merged with every src/i18n/en/<area>.json; throws when a key is defined twice. */
export function englishCatalog(): Record<string, unknown> {
  const areas: Record<string, Tree> = {};
  for (const [path, content] of Object.entries(areaFiles)) {
    const name = /\/([^/]+)\.json$/.exec(path)?.[1] ?? path;
    areas[name] = content;
  }
  return mergeCatalog(en, areas);
}
