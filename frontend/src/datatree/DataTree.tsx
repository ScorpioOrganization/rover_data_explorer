import { useCallback, useMemo, useRef, useState } from "react";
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

/** The data tree panel: search box, Built-in with Time, every topic with its fields. */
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
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(["builtin"]));
  const search = useRef<HTMLInputElement>(null);

  const tree = useMemo(() => (schema ? buildTree(schema) : []), [schema]);
  const searching = query.trim() !== "";
  const shown = useMemo(() => filterTree(tree, query), [tree, query]);
  const shownOpen = useMemo(() => (searching ? branchIds(shown) : open), [searching, shown, open]);

  const toggle = useCallback((id: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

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
      <div role="tree" aria-label={t("datatree.title")} className="rde-datatree-tree">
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
            />
          ))
        )}
      </div>
    </section>
  );
}
