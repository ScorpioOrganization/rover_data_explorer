import {
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { useShortcut } from "../app/keyboard";
import { useSessionStore } from "../app/stores/sessionStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import { HelpPopover, TextInput } from "../app/ui";
import { showToast } from "../app/ui/Toast";
import { buildTree, type TreeNodeData } from "./buildTree";
import { filterTree } from "./search";
import { TreeNode } from "./TreeNode";
import "./datatree.css";

/** Ids of every branch of `nodes`, for a search result that is shown fully open. */
function branchIds(nodes: TreeNodeData[]): Set<string> {
  const ids = new Set<string>();
  const walk = (list: TreeNodeData[]) => {
    for (const n of list) {
      if ("children" in n) {
        ids.add(n.id);
        walk(n.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

/** A row on screen: its node id, the id of its parent row and whether it is a branch. */
interface VisibleRow {
  id: string;
  parent: string | null;
  branch: boolean;
}

/** The rows on screen: `nodes` and the children of every open branch, depth first. */
function visibleRows(nodes: TreeNodeData[], open: ReadonlySet<string>): VisibleRow[] {
  const rows: VisibleRow[] = [];
  const walk = (list: TreeNodeData[], parent: string | null) => {
    for (const n of list) {
      const branch = "children" in n;
      rows.push({ id: n.id, parent, branch });
      if (branch && open.has(n.id)) walk(n.children, n.id);
    }
  };
  walk(nodes, null);
  return rows;
}

/** Branches closed by hand during the search `query` (a new query opens every branch again). */
interface SearchClosed {
  query: string;
  ids: ReadonlySet<string>;
}

/**
 * The data tree panel: search box, Built-in with Time, every topic with its fields. The tree is
 * one Tab stop (WAI-ARIA tree pattern): ArrowUp and ArrowDown move between rows, ArrowRight opens
 * a branch or enters it, ArrowLeft closes it or goes to the parent, Home and End go to the first
 * and last row.
 */
export function DataTree() {
  const { t } = useTranslation();
  const schema = useSessionStore((s) => s.schema);
  const addToSelected = useWorkspaceStore((s) => s.addFieldToSelected);
  // a refused field (a list of texts, a field the view's shelf does not take) says why
  const addField = useCallback(
    (field: string) => {
      const result = addToSelected(field);
      if (result !== true) showToast(result, "warn");
    },
    [addToSelected],
  );
  const [query, setQuery] = useState("");
  // the tree follows the typing a little behind, so a long result does not slow the input
  const shownQuery = useDeferredValue(query);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(["builtin"]));
  const [searchClosed, setSearchClosed] = useState<SearchClosed>({ query: "", ids: new Set() });
  const [active, setActive] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  const tree = useMemo(() => (schema ? buildTree(schema) : []), [schema]);
  const searching = shownQuery.trim() !== "";
  const shown = useMemo(() => filterTree(tree, shownQuery), [tree, shownQuery]);
  const closedNow = searchClosed.query === shownQuery ? searchClosed.ids : null;
  const shownOpen = useMemo(() => {
    if (!searching) return open;
    const ids = branchIds(shown);
    for (const id of closedNow ?? []) ids.delete(id);
    return ids;
  }, [searching, shown, open, closedNow]);
  const rows = useMemo(() => visibleRows(shown, shownOpen), [shown, shownOpen]);
  // the Tab stop: the last focused row, or the first row when that one is not on screen
  const tabStop = rows.some((r) => r.id === active) ? active : (rows[0]?.id ?? null);

  const toggle = useCallback(
    (id: string) => {
      const flip = (prev: ReadonlySet<string>) => {
        const next = new Set(prev);
        if (!next.delete(id)) next.add(id);
        return next;
      };
      // during a search every branch starts open; a click closes it until the search changes
      if (searching) {
        setSearchClosed((prev) => ({
          query: shownQuery,
          ids: flip(prev.query === shownQuery ? prev.ids : new Set()),
        }));
      } else {
        setOpen(flip);
      }
    },
    [searching, shownQuery],
  );

  const focusRow = (id: string | undefined) => {
    if (id === undefined) return;
    const el = Array.from(
      treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
    ).find((r) => r.dataset.nodeId === id);
    el?.focus();
  };

  const onTreeKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    // keys typed in a control of a row (the element input) stay there, and keys with a modifier
    // (Alt+Left is browser back) belong to the browser
    if (target.getAttribute("role") !== "treeitem") return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const at = rows.findIndex((r) => r.id === target.dataset.nodeId);
    const row = rows[at];
    if (!row) return;
    let next: string | undefined;
    switch (e.key) {
      case "ArrowDown":
        next = rows[at + 1]?.id;
        break;
      case "ArrowUp":
        next = rows[at - 1]?.id;
        break;
      case "Home":
        next = rows[0]?.id;
        break;
      case "End":
        next = rows[rows.length - 1]?.id;
        break;
      case "ArrowRight":
        if (!row.branch) return;
        if (!shownOpen.has(row.id)) toggle(row.id);
        else if (rows[at + 1]?.parent === row.id) next = rows[at + 1]?.id;
        break;
      case "ArrowLeft":
        if (row.branch && shownOpen.has(row.id)) toggle(row.id);
        else next = row.parent ?? undefined;
        break;
      default:
        return;
    }
    e.preventDefault();
    focusRow(next);
  };

  useShortcut(
    "Mod+K",
    (e) => {
      e.preventDefault();
      search.current?.focus();
      search.current?.select();
    },
    { allowInInputs: true },
  );

  return (
    <section
      className="rde-datatree"
      aria-label={t("datatree.title")}
      data-panel="datatree"
      data-tour="tree"
    >
      <header className="rde-datatree-title">
        <h2>{t("datatree.title")}</h2>
        <HelpPopover topic="panel.datatree" />
      </header>
      <TextInput
        ref={search}
        type="search"
        data-escape-clears
        className="rde-datatree-search"
        label={t("datatree.search")}
        placeholder={t("datatree.searchPlaceholder")}
        value={query}
        onChange={setQuery}
        onKeyDown={(e) => {
          if (e.key === "Escape" && query !== "") {
            e.stopPropagation();
            setQuery("");
          }
        }}
      />
      <div
        ref={treeRef}
        role="tree"
        aria-label={t("datatree.title")}
        className="rde-datatree-tree"
        onKeyDown={onTreeKeyDown}
      >
        {schema === null ? (
          <p className="rde-datatree-empty">{t("datatree.noSession")}</p>
        ) : shown.length === 0 ? (
          <p className="rde-datatree-empty">{t("datatree.noMatch")}</p>
        ) : (
          shown.map((n) => (
            <TreeNode
              key={n.id}
              node={n}
              depth={0}
              open={shownOpen}
              toggle={toggle}
              onAdd={addField}
              tabStop={tabStop}
              onActive={setActive}
            />
          ))
        )}
      </div>
    </section>
  );
}
