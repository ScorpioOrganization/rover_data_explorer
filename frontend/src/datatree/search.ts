// The search of the data tree and the field picker: a case insensitive substring of the entry
// name, the field path or the message type; Time also matches its translated name.
import i18n from "../i18n";
import type { TreeNodeData } from "./buildTree";

function has(text: string | null | undefined, q: string): boolean {
  return text !== null && text !== undefined && text.toLowerCase().includes(q);
}

function keep(node: TreeNodeData, q: string): TreeNodeData | null {
  switch (node.kind) {
    case "builtin": {
      const children = node.children.flatMap((c) => keep(c, q) ?? []);
      return children.length > 0 ? { ...node, children } : null;
    }
    case "time":
      return has("@time", q) || has(i18n.t("datatree.time"), q) ? node : null;
    case "topic": {
      const t = node.topic;
      // A topic named or typed like the query stays whole.
      if (has(t.entry, q) || has(t.full_type, q) || has(t.short_type, q)) return node;
      const children = node.children.flatMap((c) => keep(c, q) ?? []);
      return children.length > 0 ? { ...node, children } : null;
    }
    case "group":
    case "child": {
      const children = node.children.flatMap((c) => keep(c, q) ?? []);
      return children.length > 0 ? { ...node, children } : null;
    }
    case "field":
      return has(node.field, q) ? node : null;
  }
}

/**
 * Nodes matching `query` (case insensitive, on entry, field path and type) with their ancestors;
 * an empty query returns `nodes` itself. A topic matched by its own name or type keeps every
 * field.
 */
export function filterTree(nodes: TreeNodeData[], query: string): TreeNodeData[] {
  const q = query.trim().toLowerCase();
  if (q === "") return nodes;
  return nodes.flatMap((n) => keep(n, q) ?? []);
}

/** The field and Time leaves of `nodes`, in tree order. */
export function leaves(nodes: TreeNodeData[]): Extract<TreeNodeData, { kind: "field" | "time" }>[] {
  return nodes.flatMap((n) =>
    n.kind === "field" || n.kind === "time" ? [n] : "children" in n ? leaves(n.children) : [],
  );
}
